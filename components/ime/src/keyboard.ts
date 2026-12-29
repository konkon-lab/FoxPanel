// VR 键盘的输入：键盘面板发来的键位交给当前语言和模式的输入引擎(engine.ts：直接打字母、rime、内置韩文、外接输入引擎)，
// 引擎给出的输入串和候选放进键盘状态，上屏文字插入输入框。发送、自动送出、PIN 在 outbox.ts。
// 会改输入状态的入口(act、candidateSlice、setMode、refresh、followEngine、dictated、dictationEnded、dictationSettled、dictationLost、importSogou、rime 引擎部署前后和工作线程终止后的切换)
// 按队列依次执行：按键结果须等待引擎返回，下一个键须在此之后读取状态。私有方法和引擎方法均在队列中执行，不能再调用这些入口等待同一队列(否则会死锁)；
// 它们只改状态并以 touch 标明，一个操作结束时由队列发布一次。

import type { CandidateItem, CandidateSlice, DictationRun, IdleKey, IdleKeyNotice, ImePack, KeyCode, KeyboardAction, KeyboardEngineUpdate, KeyboardSettings, KeyboardState, PackMode, UiLang } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import { isIdleKey } from '../../_shared/keyboard.ts';
import type { ImePort } from './client.ts';
import { hasEmoji } from './emoji.ts';
import { NO_READINGS, type EngineHost, type InputEngine, type Readings } from './engine.ts';
import { DirectEngine } from './engine-direct.ts';
import { ExternalEngine, type EngineRemote } from './engine-external.ts';
import { HangulEngine } from './engine-hangul.ts';
import { RimeEngine } from './engine-rime.ts';
import { currentPack, modeOf, PINYIN_SCHEMA } from './imepack.ts';
import { keyMeaning } from './keys.ts';
import { Outbox, type OutboxDeps } from './outbox.ts';
import type { PredictName } from './predict.ts';
import type { RimePaths } from './rime.ts';
import { findSogouUserDict, importSogouDict } from './sogou.ts';
import { TextBuffer } from './text.ts';

// Tab 键插入的文字
const TAB = '    ';
// 语音输入停止后等待结果到齐的最长时间(毫秒)，超过后这一次按结束处理
export const SETTLE_MS = 60_000;

// 导入搜狗词库的结果：count 是导入的词条数，error 是给用户看的原因
type SogouImport = { ok: true; count: number } | { ok: false; error: string };

export interface KeyboardDeps extends Omit<OutboxDeps, 'text'> {
  save(patch: Partial<KeyboardSettings>): void;
  clearOutputs(): void;                           // 清除各发送目标显示的内容
  setOutput(id: string, on: boolean): void;       // 启用或停用一个组件；仅以 outputs() 中的 id 调用
  outputs(): KeyboardState['outputs'];            // 装着的发送目标
  dictate(on: boolean, hold: boolean): void;      // 开关语音输入；hold = 这一次由按住按键开始(关闭时不看)
  clipboard: { read(): Promise<string>; write(text: string): void };
  canDictate(): boolean;                          // 语音输入可用
  dictationWaits(): boolean;                      // 语音输入的提供方会在每次停止后告知结果到齐
  broadcast(state: KeyboardState): void;
  ime: ImePort;                                   // 输入法工作线程
  engine: EngineRemote;                           // 外接输入引擎生效的提供方
  rimePaths: RimePaths;
  hanjaFile: string;                              // 韩文汉字词库
  predict(table: PredictName, text: string): Promise<string[]>;   // 联想表 table 里 text 之后常接的词
  packs(): readonly ImePack[];                    // 键盘上的语言，按语言面板顺序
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
  private readings: Readings = NO_READINGS;       // 输入串的读法
  private predictions: string[] = [];          // 显示着的联想词
  private committed = false;                   // 正在执行的操作里有引擎转换出的文字上屏，或选了联想词
  private dictating = false;
  private dictation = '';
  private speech: DictationRun | null = null;   // 这一次语音输入：从开始到结果到齐
  private settling: ReturnType<typeof setTimeout> | undefined;   // 等待结果到齐的时限
  private heldOutside = false;                // 本次按住的退格或方向键始于输入框为空时
  private idleKey: IdleKeyNotice | null = null;   // 输入框为空时最近一次按下的退格或方向键
  private touched = false;                    // 正在执行的操作改了状态，结束时需要发布
  private ops: Promise<unknown> = Promise.resolve();   // 操作队列的末尾

  constructor(deps: KeyboardDeps) {
    this.deps = deps;
    this.outbox = new Outbox({ ...deps, text: () => this.buf.text });
    const host = this.host();
    this.direct = new DirectEngine(host);
    this.rime = new RimeEngine(deps.ime, deps.rimePaths, host, {
      queue: op => this.enqueue(op),
      discard: () => this.active.discard(),
      useCurrent: () => this.useCurrent(),
    });
    this.hangul = new HangulEngine(deps.hanjaFile, host);
    this.external = new ExternalEngine(deps.engine, host);
    this.active = this.rime;
  }

  // 语言列表首次就绪、各语言的 rime 文件变化后：部署词库并确定当前语言；部署开始和结束时各发布一次状态
  deploy(): Promise<void> {
    return this.rime.deploy();
  }

  // 组件卸载时：若正在语音输入则通知其提供方停止，并停止计时器和工作线程；工作线程退出后返回
  stop(): Promise<void> {
    if (this.dictating) this.deps.dictate(false, false);
    clearTimeout(this.settling);
    this.outbox.stop();
    return this.rime.stop();
  }

  // ---------- 排队 ----------

  // 加入操作队列末尾执行，返回其结果；前面的操作失败不影响后续操作
  private enqueue<T>(op: () => T | Promise<T>): Promise<T> {
    const p = this.ops.then(() => this.run(op));
    this.ops = p.catch(() => undefined);
    return p;
  }

  // 执行一个操作；它改了状态时(中途出错的同样)结束时发布一次
  private async run<T>(op: () => T | Promise<T>): Promise<T> {
    try {
      return await op();
    } finally {
      if (this.touched) {
        this.touched = false;
        this.deps.broadcast(this.snapshot());
      }
    }
  }

  // 排队执行、不等结果的操作：出错记日志
  private background(op: () => void | Promise<void>): void {
    void this.enqueue(op).catch((e: unknown) => this.deps.log(`ime: ${errorText(e)}`, 'error'));
  }

  // ---------- 状态 ----------

  private snapshot(): KeyboardState {
    return {
      status: this.active.status, lang: this.lang, uiLang: this.deps.uiLang(), packs: [...this.deps.packs()], pack: this.pack, mode: this.mode,
      text: this.buf.text, caret: this.buf.caret, selStart: this.buf.selStart, selEnd: this.buf.selEnd,
      composition: this.composition, compositionCaret: this.compositionCaret, compositionFixed: this.readings.fixed,
      candidates: this.candidates, candidatesNext: this.candidatesNext, spellings: this.readings.options, spelling: this.readings.current,
      predictions: this.predictions, dictating: this.dictating, dictation: this.dictation, dictationRun: this.speech, idleKey: this.idleKey,
      canDictate: this.deps.canDictate(), outputs: this.deps.outputs(),
      settings: this.deps.settings(),
    };
  }

  // 状态有变(含从依赖项读取的语言列表、设置、发送目标等)：操作结束时发布
  private touch(): void {
    this.touched = true;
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
      show: (composition, caret, candidates, next = null, readings = NO_READINGS) => {
        this.composition = composition;
        this.compositionCaret = caret;
        this.candidates = candidates.filter(c => !hasEmoji(c.text));
        this.candidatesNext = next;
        this.readings = readings;
        this.touch();
      },
      insert: text => this.insert(text),
      commit: text => {
        this.insert(text);
        this.committed = true;
      },
      editKey: code => this.editKey(code),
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

  // 按设置确定当前语言包、模式和处理它们的引擎：语言包或引擎变化时，前一个引擎释放资源并丢弃未完成的输入
  private async useCurrent(): Promise<void> {
    const { lang, modes } = this.deps.settings();
    const pack = currentPack(this.deps.packs(), lang);
    const engine = this.engineOf(pack, modeOf(pack, modes));
    this.touch();
    if (pack.id !== this.lang || engine !== this.active) {
      this.forget();
      await this.active.release();
      await this.active.discard();
      this.lang = pack.id;
      this.active = engine;
    }
    await this.active.use();
  }

  // 外接输入引擎的提供方或它发布的状态变化；update = 状态中最近一次自己发生的变化
  followEngine(provider: string | null, update: KeyboardEngineUpdate | null): void {
    this.background(() => this.external.follow(provider, update));
  }

  // 从 after 往后续取候选
  candidateSlice(after: number, limit: number): Promise<CandidateSlice> {
    return this.enqueue(async () => {
      const slice = await this.active.more(after, limit);
      return { items: slice.items.filter(c => !hasEmoji(c.text)), next: slice.next };
    });
  }

  // ---------- 联想 ----------

  // 清除显示着的联想词和「本次操作有文字上屏」的标记
  private forget(): void {
    if (this.predictions.length) this.touch();
    this.predictions = [];
    this.committed = false;
  }

  // 一次操作结束时：操作里有文字上屏、不在输入中、当前模式写了联想表且联想开着时，按光标前的文字给出联想词
  private async predict(): Promise<void> {
    const table = this.mode.predict;
    if (!this.committed || this.composing || table === undefined || !this.deps.settings().predict) return;
    const words = await this.deps.predict(table, this.buf.text.slice(0, this.buf.caret));
    if (!words.length) return;
    this.predictions = words;
    this.touch();
  }

  // ---------- 文字 ----------

  private insert(s: string): void {
    this.buf.insert(s);
    this.changed();
  }

  // 不经过输入引擎的一段文字：输入中的内容上屏后插入；之后没有联想词
  private async typeText(s: string): Promise<void> {
    this.outbox.typed();
    await this.active.commit();
    this.insert(s);
    this.forget();
  }

  // 输入框的文字变了
  private changed(): void {
    this.outbox.textChanged();
    this.touch();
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
    this.forget();
  }

  // ---------- 页面操作 ----------

  act(a: KeyboardAction): Promise<void> {
    return this.enqueue(() => this.handle(a));
  }

  // 一个操作：显示着的联想词在操作开始时清除，操作里有文字上屏的在结束时给出新的
  private async handle(a: KeyboardAction): Promise<void> {
    const shown = this.predictions;
    this.forget();
    await this.perform(a, shown);
    await this.predict();
  }

  // shown = 操作开始时显示着的联想词
  private async perform(a: KeyboardAction, shown: readonly string[]): Promise<void> {
    switch (a.kind) {
      case 'key':
        if (isIdleKey(a.code)) this.idlePressed(a.code, a.repeat === true);
        return this.key(a.code, a.shift);
      case 'text': return this.typeText(a.text);
      case 'select': return this.active.select(a.index);
      case 'spell': return this.active.spell(a.index);
      case 'predict':
        if (!shown.includes(a.text)) return;
        this.outbox.typed();
        this.insert(a.text);
        this.committed = true;
        return;
      case 'caret':
        this.buf.moveTo(a.position);
        return this.touch();
      case 'range':
        this.buf.select(a.start, a.end);
        return this.touch();
      case 'paste': {
        const text = await this.deps.clipboard.read();
        if (text) this.insert(text.replace(/\r?\n/g, ' '));
        return;
      }
      case 'copy':
        this.deps.clipboard.write(this.buf.hasSelection ? this.buf.selected : this.buf.text);
        return;
      case 'clear': return this.clean();
      case 'hidden': return this.active.release();
      case 'send': return this.send();
      case 'dictate': return this.dictating ? this.endListening(true) : this.listen(false);
      case 'dictateHold':
        if (a.on && !this.dictating) return this.listen(true);
        if (!a.on && this.dictating && this.speech?.hold) return this.endListening(true);
        return;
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
  }

  // 输入框为空时的退格、方向键记入状态(序号加 1)；按下时仍有文字的，即使本次长按将其删空也不记录
  private idlePressed(key: IdleKey, repeat: boolean): void {
    const empty = !this.buf.text && !this.composing && !this.dictation;
    if (!repeat || !empty) this.heldOutside = empty;
    if (!empty || !this.heldOutside) return;
    this.idleKey = { seq: (this.idleKey?.seq ?? 0) + 1, key, repeat };
    this.touch();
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
    this.touch();
  }

  // 修改一种语言的模式(主窗口的语言详情)：在队列中执行时才读取各语言的模式，避免覆盖先前的模式改动
  setMode(lang: string, mode: string): void {
    this.background(() => this.updateSettings({ modes: { ...this.deps.settings().modes, [lang]: mode } }));
  }

  private async updateSettings(patch: Partial<KeyboardSettings>): Promise<void> {
    this.deps.save(patch);
    this.outbox.settingsChanged(patch);
    this.forget();
    this.touch();
    // 当前语言或某个语言的模式变了
    if (patch.modes !== undefined || patch.lang !== undefined) await this.useCurrent();
  }

  // ---------- 语音输入 ----------

  // 开始语音输入；语音输入不可用时不开始。hold = 由按住按键开始
  private listen(hold: boolean): void {
    if (!this.deps.canDictate()) return;
    clearTimeout(this.settling);
    this.dictating = true;
    this.dictation = '';
    this.speech = { hold, said: '', waiting: false };
    this.deps.dictate(true, hold);
    this.touch();
  }

  // 停止收音；tell = 通知提供方停止。提供方会告知结果到齐时，这一次保留到 dictationSettled，最多等待 SETTLE_MS
  private endListening(tell: boolean): void {
    if (tell) this.deps.dictate(false, false);
    this.dictating = false;
    this.dictation = '';
    this.speech = this.speech && this.deps.dictationWaits() ? { ...this.speech, waiting: true } : null;
    if (this.speech) this.settling = setTimeout(() => this.settled(`recognition results did not arrive within ${SETTLE_MS / 1000}s`), SETTLE_MS);
    this.touch();
  }

  // 等待结果的那一次结束；warn 是超过时限时记录的警告
  private settled(warn?: string): void {
    this.background(() => {
      if (!this.speech?.waiting) return;
      clearTimeout(this.settling);
      if (warn) this.deps.log(warn, 'warn');
      this.speech = null;
      this.touch();
    });
  }

  // 识别结果：没说完的一句仅在语音输入中显示；说完的一句清除显示着的半句后原样插入(只有空白的不插入)，语音输入已停止时同样插入，
  // 属于这一次语音输入的记进它已说完的文字
  dictated(text: string, final: boolean): void {
    this.background(() => {
      if (!final) {
        if (!this.dictating) return;
        this.dictation = text;
        return this.touch();
      }
      this.dictation = '';
      this.touch();
      if (!text.trim()) return;
      if (this.speech) this.speech = { ...this.speech, said: this.speech.said + text };
      return this.typeText(text);
    });
  }

  // 麦克风或识别在别处停止时，语音输入随之结束，这一次余下的结果照常等待
  dictationEnded(): void {
    this.background(() => {
      if (this.dictating) this.endListening(false);
    });
  }

  // 停止的那一次语音输入的结果已到齐
  dictationSettled(): void {
    this.settled();
  }

  // 语音输入的提供方更换或不再可用：正在进行和等待结果的语音输入均结束
  dictationLost(): void {
    this.background(() => {
      if (!this.dictating && !this.speech) return;
      clearTimeout(this.settling);
      this.dictating = false;
      this.dictation = '';
      this.speech = null;
      this.touch();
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
        const count = await this.withUserDict(() => importSogouDict(src, this.deps.rimePaths.staging, file => this.rime.importDict(PINYIN_SCHEMA, file)));
        if (count < 0) return { ok: false, error: 'rime 导入失败' };
        this.deps.log(`imported ${count} words from sogou (${src})`);
        return { ok: true, count };
      } catch (e) {
        this.deps.log(`sogou import failed: ${errorText(e)}`, 'warn');
        return { ok: false, error: errorText(e) };
      }
    });
  }

  // ---------- 个人词库 ----------

  // 把拼音的 rime 用户词库导出到 file(每行 词\t编码\t次数)；返回条数，失败为 -1，rime 未就绪时为 null
  exportWords(file: string): Promise<number | null> {
    return this.userWords(() => this.rime.exportDict(PINYIN_SCHEMA, file));
  }

  // 把 file(每行 词\t编码\t次数，次数为负即删除)导入拼音的 rime 用户词库；返回条数，失败为 -1，rime 未就绪时为 null
  importWords(file: string): Promise<number | null> {
    return this.userWords(() => this.rime.importDict(PINYIN_SCHEMA, file));
  }

  private userWords(op: () => Promise<number>): Promise<number | null> {
    return this.enqueue(() => (this.rime.status === 'ready' ? this.withUserDict(op) : null));
  }

  // 读写 rime 用户词库的一段操作(rime 已就绪时调用)：线程关闭会话，其中未完成的输入串随之丢失，之前予以丢弃；
  // 之后(出错时同样)线程里是新会话，重新选择当前语言的方案
  private async withUserDict<T>(op: () => Promise<T>): Promise<T> {
    try {
      if (this.active === this.rime) await this.rime.discard();
      return await op();
    } finally {
      await this.active.use();
    }
  }
}
