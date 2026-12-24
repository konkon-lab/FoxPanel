// VR 键盘的输入：键盘面板发来的键位交给当前语言和模式的输入引擎(engine.ts：直接打字母、rime、内置韩文、外接输入引擎)，
// 引擎给出的输入串和候选放进键盘状态，上屏文字插入输入框。发送、自动送出、PIN 在 outbox.ts。
// 会改输入状态的入口(act、candidateSlice、setMode、refresh、engineUpdate、engineRestarted、dictated、dictationEnded、importSogou、部署前后的切换、工作线程终止后的处理)
// 按队列依次执行：按键结果须等待引擎返回，下一个键须在此之后读取状态。私有方法和引擎方法均在队列中执行，不能再调用这些入口等待同一队列(否则会死锁)。

import type { CandidateItem, CandidateSlice, IdleKey, IdleKeyNotice, ImePack, KeyCode, KeyboardAction, KeyboardEngineResult, KeyboardSettings, KeyboardState, KeyboardStatus, PackMode, UiLang } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import { isIdleKey } from '../../_shared/keyboard.ts';
import type { SogouImport } from './channels.ts';
import type { ImePort } from './client.ts';
import { hasEmoji } from './emoji.ts';
import type { EngineHost, InputEngine } from './engine.ts';
import { DirectEngine } from './engine-direct.ts';
import { ExternalEngine, type EngineCall } from './engine-external.ts';
import { HangulEngine } from './engine-hangul.ts';
import { RimeEngine } from './engine-rime.ts';
import { currentPack, modeOf, PINYIN_SCHEMA } from './imepack.ts';
import { keyMeaning } from './keys.ts';
import { Outbox, type OutboxDeps } from './outbox.ts';
import type { RimePaths } from './rime.ts';
import { findSogouUserDict, importSogouDict } from './sogou.ts';
import { TextBuffer } from './text.ts';

// Tab 键插入的文字
const TAB = '    ';

export interface KeyboardDeps extends Omit<OutboxDeps, 'text'> {
  save(patch: Partial<KeyboardSettings>): void;
  sogouImported(count: number): void;             // 搜狗词库导入完成，count = 条数
  clearOutputs(): void;                           // 清除各发送目标显示的内容
  setOutput(id: string, on: boolean): void;       // 启用或停用一个组件；仅以 outputs() 中的 id 调用
  outputs(): KeyboardState['outputs'];            // 装着的发送目标
  dictate(on: boolean): void;                     // 开关语音输入
  clipboard: { read(): Promise<string>; write(text: string): void };
  canDictate(): boolean;                          // 语音输入可用
  broadcast(state: KeyboardState): void;
  ime: ImePort;                                   // 输入法工作线程
  engine: EngineCall;                             // 把调用交给外接输入引擎的提供方
  rimePaths: RimePaths;
  hanjaFile: string;                              // 韩文汉字词库
  packs(): readonly ImePack[];                    // 开着的语言，按语言面板顺序
  uiLang(): UiLang;                               // 键盘上文字的语言
}

export class KeyboardService {
  private readonly deps: KeyboardDeps;
  private readonly outbox: Outbox;
  private readonly buf = new TextBuffer();
  private readonly direct: DirectEngine;
  private readonly rime: RimeEngine;
  private readonly hangul: HangulEngine;
  private readonly external: ExternalEngine;
  private active: InputEngine;                 // 当前语言和模式的引擎，保存未完成的输入
  private lang = '';                           // 当前语言包；空 = 尚未确定
  private composition = '';                    // 显示用的输入串
  private compositionCaret = 0;
  private candidates: CandidateItem[] = [];
  private candidatesNext: number | null = null;   // 候选没给全时往后续取的位置
  private dictating = false;
  private dictation = '';
  private heldOutside = false;                // 本次按住的退格或方向键始于输入框为空时
  private idleKey: IdleKeyNotice | null = null;   // 输入框为空时最近一次按下的退格或方向键
  private ops: Promise<unknown> = Promise.resolve();       // 操作队列的末尾
  private deploys: Promise<void> = Promise.resolve();      // 部署(初始化、重新部署)队列的末尾

  constructor(deps: KeyboardDeps) {
    this.deps = deps;
    this.outbox = new Outbox({ ...deps, text: () => this.buf.text });
    const host = this.host();
    this.direct = new DirectEngine(host);
    this.rime = new RimeEngine(deps.ime, host);
    this.hangul = new HangulEngine(deps.hanjaFile, host);
    this.external = new ExternalEngine(deps.engine, host);
    this.active = this.rime;
    deps.ime.onDown(() => this.rimeDown());
  }

  // 语言列表就绪后调用一次：初始化 rime 并部署词库(首次较慢)，并按设置确定当前语言。
  // 部署期间的状态(语言包、界面语言、设置已有)在开始时推一次
  start(): Promise<void> {
    this.refresh();
    return this.deploy(async () => {
      let status: KeyboardStatus = 'ready';
      try {
        await this.rime.init(this.deps.rimePaths);
        this.deps.log('ime ready');
      } catch (e) {
        status = 'failed';
        this.deps.log(`ime init failed: ${errorText(e)}`, 'error');
      }
      await this.enqueue(() => {
        this.rime.mark(status);
        return this.useCurrent();
      });
    });
  }

  // 语言包安装或卸载后：重新部署 rime 并按设置确定当前语言；rime 无法使用时仅确定当前语言
  redeploy(): Promise<void> {
    return this.deploy(async () => {
      if (this.rime.status === 'failed') return this.enqueue(() => this.useCurrent());
      await this.enqueue(async () => {
        await this.active.discard();
        this.rime.mark('deploying');
        this.emit();
      });
      try {
        await this.rime.deploy();
        this.deps.log('ime redeployed');
      } catch (e) {
        this.deps.log(`ime redeploy failed: ${errorText(e)}`, 'error');
      }
      // 部署失败时工作线程同样会重建会话，rime 仍可使用
      await this.enqueue(() => {
        this.rime.mark('ready');
        return this.useCurrent();
      });
    });
  }

  // 工作线程意外终止：rime 此后无法使用。当前语言由 rime 处理时丢弃未完成的输入并发布新状态
  private rimeDown(): void {
    this.rime.mark('failed');
    this.background(async () => {
      if (this.active !== this.rime) return;
      await this.rime.discard();
      this.emit();
    });
  }

  // 组件卸载时：若正在语音输入则通知其提供方停止，并停止计时器和工作线程；工作线程退出后返回
  stop(): Promise<void> {
    if (this.dictating) this.deps.dictate(false);
    this.outbox.stop();
    return this.rime.stop();
  }

  // ---------- 排队 ----------

  // 加入操作队列末尾执行，返回其结果；前面的操作失败不影响后续操作
  private enqueue<T>(op: () => T | Promise<T>): Promise<T> {
    const p = this.ops.then(op);
    this.ops = p.catch(() => undefined);
    return p;
  }

  // 排队执行、不等结果的操作：出错记日志
  private background(op: () => void | Promise<void>): void {
    void this.enqueue(op).catch((e: unknown) => this.deps.log(`ime: ${errorText(e)}`, 'error'));
  }

  // 部署依次执行；等待 rime 部署期间不占用操作队列：按键照常处理，依赖 rime 的操作不生效
  private deploy(step: () => Promise<void>): Promise<void> {
    this.deploys = this.deploys.then(step).catch((e: unknown) => this.deps.log(`ime deploy: ${errorText(e)}`, 'error'));
    return this.deploys;
  }

  // ---------- 状态 ----------

  private snapshot(): KeyboardState {
    return {
      status: this.active.status, lang: this.lang, uiLang: this.deps.uiLang(), packs: [...this.deps.packs()], pack: this.pack, mode: this.mode,
      text: this.buf.text, caret: this.buf.caret, selStart: this.buf.selStart, selEnd: this.buf.selEnd,
      composition: this.composition, compositionCaret: this.compositionCaret, candidates: this.candidates, candidatesNext: this.candidatesNext,
      dictating: this.dictating, dictation: this.dictation, idleKey: this.idleKey,
      canDictate: this.deps.canDictate(), outputs: this.deps.outputs(),
      settings: this.deps.settings(),
    };
  }

  private emit(): void {
    this.deps.broadcast(this.snapshot());
  }

  // 语言开关、顺序、界面语言、发送目标或语音输入变化时：重新确定当前语言(已停用时使用第一个已启用的语言)，并发布新状态
  refresh(): void {
    this.background(() => this.useCurrent());
  }

  // ---------- 语言包和引擎 ----------

  // 当前语言包：尚未确定时按设置，已停用或卸载时使用第一个已启用的语言包
  private get pack(): ImePack {
    return currentPack(this.deps.packs(), this.lang || this.deps.settings().lang);
  }

  private get mode(): PackMode {
    return modeOf(this.pack, this.deps.settings().modes);
  }

  // 存在未完成的输入：有输入串，或无输入串但引擎仍提供候选
  private get composing(): boolean {
    return this.composition !== '' || this.candidates.length > 0;
  }

  // 一种语言在一个模式下用的引擎：写了 direct 的模式直接打字母，其余按语言的 engine
  private engineOf(pack: ImePack, mode: PackMode): InputEngine {
    if (mode.direct) return this.direct;
    if (pack.engine === 'hangul') return this.hangul;
    return pack.engine === 'external' ? this.external : this.rime;
  }

  // 给引擎用的部分
  private host(): EngineHost {
    const kb = (): KeyboardService => this;
    return {
      get pack() { return kb().pack; },
      get mode() { return kb().mode; },
      get composition() { return kb().composition; },
      get candidates() { return kb().candidates; },
      get composing() { return kb().composing; },
      show: (composition, caret, candidates, next = null) => {
        this.composition = composition;
        this.compositionCaret = caret;
        this.candidates = candidates.filter(c => !hasEmoji(c.text));
        this.candidatesNext = next;
      },
      insert: (text, emit) => this.insert(text, emit),
      editKey: code => this.editKey(code),
      emit: () => this.emit(),
      log: this.deps.log,
    };
  }

  // 切换语言或模式；已停用的语言包不可切换
  private async setLang(lang: string, mode?: string): Promise<void> {
    const pack = this.deps.packs().find(p => p.id === lang);
    if (!pack) return;
    const modes = { ...this.deps.settings().modes };
    if (mode !== undefined && pack.modes.some(m => m.id === mode)) modes[lang] = mode;
    this.deps.save({ lang, modes });
    await this.useCurrent();
  }

  // 按设置确定当前语言包、模式和处理它们的引擎：语言包或引擎变化时，前一个引擎释放资源并丢弃未完成的输入；最后发布一次状态
  private async useCurrent(): Promise<void> {
    const { lang, modes } = this.deps.settings();
    const pack = currentPack(this.deps.packs(), lang);
    const engine = this.engineOf(pack, modeOf(pack, modes));
    if (pack.id !== this.lang || engine !== this.active) {
      await this.active.release();
      await this.active.discard();
      this.lang = pack.id;
      this.active = engine;
    }
    await this.active.use();
    this.emit();
  }

  // 外接输入引擎自身发生的变化：仅处理属于当前语言的变化
  engineUpdate(pack: string, result: KeyboardEngineResult): void {
    this.background(() => {
      if (this.lang === pack && this.active === this.external) this.external.update(result);
    });
  }

  // 外接输入引擎的提供方变更(含注销、重新登记)时，已记录的结果序号作废；seen = 其状态中已有的变化(所属语言、序号)，仅记录、不应用
  engineRestarted(seen: { pack: string; revision: number } | null): void {
    this.background(() => this.external.restart(seen));
  }

  // 从 after 往后续取候选
  candidateSlice(after: number, limit: number): Promise<CandidateSlice> {
    return this.enqueue(async () => {
      const slice = await this.active.more(after, limit);
      return { items: slice.items.filter(c => !hasEmoji(c.text)), next: slice.next };
    });
  }

  // ---------- 文字 ----------

  private insert(s: string, emit = true): void {
    this.buf.insert(s);
    this.changed(emit);
  }

  // 不经过输入引擎的一段文字：输入中的内容上屏后插入
  private async typeText(s: string): Promise<void> {
    this.outbox.typed();
    await this.active.commit();
    this.insert(s);
  }

  // 输入框的文字变了
  private changed(emit = true): void {
    this.outbox.textChanged();
    if (emit) this.emit();
  }

  private async clean(): Promise<void> {
    this.buf.clear();
    await this.active.discard();
    this.changed();
  }

  // 发送输入框的文字(空文字同样发送，用于清空聊天框等显示)；启用 PIN 时文字保留在输入框
  private async send(): Promise<void> {
    await this.active.commit();
    this.outbox.send(this.buf.text);
    if (!this.deps.settings().pinMessage) await this.clean();
  }

  // ---------- 页面操作 ----------

  act(a: KeyboardAction): Promise<void> {
    return this.enqueue(() => this.handle(a));
  }

  private async handle(a: KeyboardAction): Promise<void> {
    switch (a.kind) {
      case 'key':
        if (isIdleKey(a.code)) this.idlePressed(a.code, a.repeat === true);
        return this.key(a.code, a.shift);
      case 'text': return this.typeText(a.text);
      case 'select': return this.active.select(a.index);
      case 'caret':
        this.buf.moveTo(a.position);
        break;
      case 'range':
        this.buf.select(a.start, a.end);
        break;
      case 'paste': {
        const text = await this.deps.clipboard.read();
        if (text) this.insert(text.replace(/\r?\n/g, ' '));
        return;
      }
      case 'copy':
        this.deps.clipboard.write(this.buf.hasSelection ? this.buf.selected : this.buf.text);
        return;
      case 'clear': return this.clean();
      case 'hidden':
        await this.active.release();
        break;
      case 'send': return this.send();
      case 'dictate':
        this.dictating = !this.dictating && this.deps.canDictate();
        this.deps.dictate(this.dictating);
        this.dictation = '';
        break;
      case 'clearOutputs':
        this.deps.clearOutputs();
        return;
      case 'output':
        // 仅启停已安装的发送目标：页面传入的 id 属于其他组件或不存在时忽略
        if (this.deps.outputs().some(o => o.id === a.id)) this.deps.setOutput(a.id, a.on);
        return;
      case 'lang': return this.setLang(a.lang, a.mode);
      case 'settings': return this.updateSettings(a.patch);
    }
    this.emit();
  }

  // 输入框为空时的退格、方向键记入状态(序号加 1)并发布一次；按下时仍有文字的，即使本次长按将其删空也不记录
  private idlePressed(key: IdleKey, repeat: boolean): void {
    const empty = !this.buf.text && !this.composing && !this.dictation;
    if (!repeat || !empty) this.heldOutside = empty;
    if (!empty || !this.heldOutside) return;
    this.idleKey = { seq: (this.idleKey?.seq ?? 0) + 1, key, repeat };
    this.emit();
  }

  // 一个键：Tab 是四个空格，输入中的内容上屏后插入；别的交给当前语言的引擎
  private async key(code: KeyCode, shift: boolean): Promise<void> {
    if (code === 'Tab') return this.typeText(TAB);
    this.outbox.typed();
    return this.active.key(code, shift, keyMeaning(code, shift));
  }

  // 输入框里的编辑键
  private editKey(code: KeyCode): Promise<void> | void {
    switch (code) {
      case 'Backspace': this.buf.backspace(); return this.changed();
      case 'Delete': this.buf.deleteForward(); return this.changed();
      case 'Enter': return this.send();
      case 'ArrowLeft': this.buf.step(-1); break;
      case 'ArrowRight': this.buf.step(1); break;
      case 'ArrowUp': case 'Home': this.buf.moveTo(0); break;
      case 'ArrowDown': this.buf.moveTo(this.buf.text.length); break;
      default: return;
    }
    this.emit();
  }

  // 修改一种语言的模式(主窗口的语言详情)：在队列中执行时才读取各语言的模式，避免覆盖先前的模式改动
  setMode(lang: string, mode: string): void {
    this.background(() => this.updateSettings({ modes: { ...this.deps.settings().modes, [lang]: mode } }));
  }

  private async updateSettings(patch: Partial<KeyboardSettings>): Promise<void> {
    this.deps.save(patch);
    this.outbox.settingsChanged(patch);
    // 当前语言或某个语言的模式变了
    if (patch.modes !== undefined || patch.lang !== undefined) await this.useCurrent();
    else this.emit();
  }

  // ---------- 语音输入 ----------

  // 识别结果：没说完的一句仅在语音输入中显示；说完的一句清除显示着的半句后插入，语音输入已停止时同样插入
  dictated(text: string, final: boolean): void {
    this.background(() => {
      if (!final) {
        if (!this.dictating) return;
        this.dictation = text;
        return this.emit();
      }
      this.dictation = '';
      const sentence = text.trim();
      return sentence ? this.typeText(sentence) : this.emit();
    });
  }

  // 麦克风或识别在别处停止时，语音输入随之结束
  dictationEnded(): void {
    this.background(() => {
      if (!this.dictating) return;
      this.dictating = false;
      this.dictation = '';
      this.emit();
    });
  }

  // ---------- 搜狗词库 ----------

  // 把本机搜狗用户词库导入拼音的 rime 用户词库
  importSogou(): Promise<SogouImport> {
    return this.enqueue(async (): Promise<SogouImport> => {
      if (this.rime.status !== 'ready') return { ok: false, error: '输入法尚未就绪' };
      const src = findSogouUserDict();
      if (!src) return { ok: false, error: '未找到搜狗用户词库' };
      try {
        // 导入时线程关闭会话，其中未完成的输入串随之丢失：导入前予以丢弃
        if (this.active === this.rime) await this.rime.discard();
        const count = await importSogouDict(src, this.deps.rimePaths.staging, file => this.rime.importDict(PINYIN_SCHEMA, file));
        if (count < 0) return { ok: false, error: 'rime 导入失败' };
        this.deps.sogouImported(count);
        this.deps.log(`imported ${count} words from sogou (${src})`);
        return { ok: true, count };
      } catch (e) {
        this.deps.log(`sogou import failed: ${errorText(e)}`, 'warn');
        return { ok: false, error: errorText(e) };
      } finally {
        // 导入之后(出错时同样)线程里是新会话：重新选择当前语言的方案
        await this.active.use();
        this.emit();
      }
    });
  }
}
