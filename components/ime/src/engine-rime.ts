// rime 的语言：键交给 rime(工作线程)，按语言和模式处理它回来的输入串、候选和上屏文字。

import type { CandidateSlice, KeyboardStatus, KeyCode } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import type { ImePort } from './client.ts';
import { candidateIndex, commitBySpace, commitShown, COMMIT_SPACES, NO_MORE, type EngineHost, type InputEngine } from './engine.ts';
import type { KeyMeaning } from './keys.ts';
import type { ImeReply, ImeResult, SessionRequest } from './protocol.ts';
import type { RimePaths } from './rime.ts';

// 输入串里的编辑键 → rime 键名
const RIME_EDIT: Partial<Record<KeyCode, string>> = {
  Backspace: 'BackSpace', Delete: 'Delete', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Home', Home: 'Home', ArrowDown: 'End',
};

// 平假名 → 片假名(两个区块里同一个音相差 0x60)
const toKatakana = (s: string): string => s.replace(/[ぁ-ゖ]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60));

// 键盘流程给部署用的部分：部署开始和结束时的切换各在一个操作里完成，部署期间不占用操作队列
export interface DeployFlow {
  queue(op: () => Promise<void>): Promise<void>;   // 加入操作队列末尾执行
  discard(): Promise<void> | void;                 // 丢弃当前语言未完成的输入
  useCurrent(): Promise<void>;                     // 重新确定当前语言
}

export class RimeEngine implements InputEngine {
  private state: KeyboardStatus = 'deploying';
  private initialized = false;                          // rime 已初始化：之后的部署为重新部署
  private deploys: Promise<void> = Promise.resolve();   // 部署队列的末尾
  private readonly ime: ImePort;
  private readonly paths: RimePaths;
  private readonly host: EngineHost;
  private readonly flow: DeployFlow;

  constructor(ime: ImePort, paths: RimePaths, host: EngineHost, flow: DeployFlow) {
    this.ime = ime;
    this.paths = paths;
    this.host = host;
    this.flow = flow;
    // 工作线程意外终止：rime 此后无法使用。当前语言由 rime 处理时重新确定当前语言，其间清除未完成的输入
    ime.onDown(() => {
      this.state = 'failed';
      void flow.queue(async () => {
        if (this.schema !== null) await flow.useCurrent();
      }).catch((e: unknown) => this.logDeploy(e));
    });
  }

  get status(): KeyboardStatus {
    return this.state;
  }

  // 当前语言用的 rime 方案；当前语言和模式由其他引擎处理时为 null
  private get schema(): string | null {
    const { pack, mode } = this.host;
    if (pack.engine !== 'rime' || mode.direct) return null;
    return mode.schema ?? pack.schema;
  }

  private get switches(): Record<string, boolean> {
    return this.host.mode.switches ?? {};
  }

  // 不出候选的模式(日语平假名 / 片假名)：上屏输入串
  private get kana(): boolean {
    return !!this.host.mode.output;
  }

  private get katakana(): boolean {
    return this.kana && this.host.mode.output === 'katakana';
  }

  // 使各语言的方案部署到位，并重新确定当前语言：第一次为初始化(首次较慢)，之后为重新部署；多次调用依次执行。
  // rime 无法使用时不部署，仅重新确定当前语言
  deploy(): Promise<void> {
    this.deploys = this.deploys.then(() => this.runDeploy()).catch((e: unknown) => this.logDeploy(e));
    return this.deploys;
  }

  private logDeploy(e: unknown): void {
    this.host.log(`ime deploy: ${errorText(e)}`, 'error');
  }

  private async runDeploy(): Promise<void> {
    const { flow } = this;
    if (this.state === 'failed') return flow.queue(() => flow.useCurrent());
    await flow.queue(async () => {
      await flow.discard();
      this.enter('deploying');
      await flow.useCurrent();
    });
    const state = this.initialized ? await this.redeploy() : await this.init();
    await flow.queue(() => {
      this.enter(state);
      return flow.useCurrent();
    });
  }

  // 更换状态；无法使用后保持 failed
  private enter(state: KeyboardStatus): void {
    if (this.state !== 'failed') this.state = state;
  }

  // 初始化 rime 并部署词库；返回之后的状态
  private async init(): Promise<KeyboardStatus> {
    try {
      await this.ime.request({ kind: 'init', paths: this.paths });
    } catch (e) {
      this.host.log(`ime init failed: ${errorText(e)}`, 'error');
      return 'failed';
    }
    this.initialized = true;
    await this.dropEmoji();
    this.host.log('ime ready');
    return 'ready';
  }

  // 从用户词库里删除含 emoji 的词：rime 把用过的词排在前面，空格上屏的会是候选列表没有列出的词。出错时 rime 仍可使用
  private async dropEmoji(): Promise<void> {
    try {
      const { count, failed } = await this.ime.request({ kind: 'dropEmoji' });
      if (count) this.host.log(`ime removed ${count} user words with emoji`);
      if (failed.length) this.host.log(`ime user words: cannot open ${failed.join(', ')}`, 'warn');
    } catch (e) {
      this.host.log(`ime user words: ${errorText(e)}`, 'warn');
    }
  }

  // 重新部署；失败时工作线程同样创建新会话，rime 仍可使用
  private async redeploy(): Promise<KeyboardStatus> {
    try {
      await this.ime.request({ kind: 'deploy' });
      this.host.log('ime redeployed');
    } catch (e) {
      this.host.log(`ime redeploy failed: ${errorText(e)}`, 'error');
    }
    return 'ready';
  }

  // 把词库文件导入一个方案的用户词库，返回条数(失败为 -1)；之后是新会话，由 use 选择方案
  importDict(dict: string, file: string): Promise<number> {
    return this.ime.request({ kind: 'importDict', dict, file });
  }

  // 把一个方案的用户词库导出到文件，返回条数(失败为 -1)；之后是新会话，由 use 选择方案
  exportDict(dict: string, file: string): Promise<number> {
    return this.ime.request({ kind: 'exportDict', dict, file });
  }

  // 结束 rime 和它的工作线程，线程退出后返回
  stop(): Promise<void> {
    return this.ime.stop();
  }

  private apply(r: ImeResult): void {
    const katakana = this.katakana;
    const [candidates, next] = this.kana ? [[], null] : [r.candidates, r.next];
    const readings = { options: r.spellings, current: r.spelling, fixed: r.compositionFixed };
    this.host.show(katakana ? toKatakana(r.composition) : r.composition, r.compositionCaret, candidates, next, readings);
    if (r.commit) this.host.commit(katakana ? toKatakana(r.commit) : r.commit);
  }

  // 发请求并应用结果，返回结果；rime 不能用或出错返回 null
  private async ask<R extends SessionRequest>(req: R): Promise<ImeReply<R> | null> {
    if (this.state !== 'ready') return null;
    try {
      const r = await this.ime.request(req);
      this.apply(r);
      return r;
    } catch (e) {
      this.host.log(`ime: ${errorText(e)}`, 'warn');
      return null;
    }
  }

  // 选择方案和开关；rime 不能用时没有未完成的输入
  async use(): Promise<void> {
    if (this.state !== 'ready') return this.host.show('', 0, []);
    const schema = this.schema;
    if (schema) await this.ask({ kind: 'schema', id: schema, switches: this.switches });
  }

  // 可打字的键和编辑键分开处理
  key(code: KeyCode, shift: boolean, m: KeyMeaning | null): Promise<void> | void {
    const { pack } = this.host;
    if (m) return pack.engine === 'rime' && pack.latin ? this.typeLatin(m) : this.typeInRime(m, shift);
    return this.host.composing ? this.editInRime(code) : this.host.editKey(code);
  }

  async select(index: number): Promise<void> {
    await this.ask({ kind: 'select', index });
  }

  async spell(index: number): Promise<void> {
    if (this.host.composing) await this.ask({ kind: 'spell', index });
  }

  // 光标移到输入串末尾：此后第一个候选对应整个输入串，显示的输入串、回车上屏的文字包含光标之后的部分
  private async toEnd(): Promise<void> {
    await this.ask({ kind: 'key', name: 'End' });
  }

  // 按一次空格；请求出错时返回 false
  private async pressSpace(): Promise<boolean> {
    return await this.ask({ kind: 'key', name: 'space' }) !== null;
  }

  // 光标移到输入串末尾后结束输入：不出候选的模式上屏输入串，其余以空格上屏
  async commit(): Promise<void> {
    const host = this.host;
    if (!host.composing) return;
    await this.toEnd();
    const discard = (): Promise<void> => this.discard();
    return this.kana ? commitShown(host, discard) : commitBySpace(host, () => this.pressSpace(), discard);
  }

  // rime 无法使用、清除失败时仍清除显示的输入串和候选
  async discard(): Promise<void> {
    if (this.host.composing && !await this.ask({ kind: 'clear' })) this.host.show('', 0, []);
  }

  release(): void {
    // 无需释放的资源
  }

  async more(after: number, limit: number): Promise<CandidateSlice> {
    if (this.state !== 'ready' || this.kana || !this.host.composing) return NO_MORE;
    return this.ime.request({ kind: 'slice', from: after, limit });
  }

  // 拼音文字(英文单词)：字母进输入串；空格、数字、符号在单词上屏后插入
  private async typeLatin(m: KeyMeaning): Promise<void> {
    if (m.letter) {
      await this.ask({ kind: 'key', name: m.char });
      return;
    }
    await this.commit();
    this.host.insert(m.char);
  }

  // rime 方案里一个可打字的键
  private async typeInRime(m: KeyMeaning, shift: boolean): Promise<void> {
    const host = this.host;
    const space = m.char === ' ';
    if (m.digit && host.composing) {
      // 输入中按数字：选第几个候选；没有候选(假名模式)时输入串上屏后插入数字
      const c = host.candidates[candidateIndex(m.char)];
      if (c) return this.select(c.index);
      if (host.candidates.length) return;
      await this.commit();
      return host.insert(m.char);
    }
    if (m.digit || (space && !host.composing)) return host.insert(m.char);
    if (space) return this.space();
    if (m.letter && shift) {
      // 大写字母直接插入，输入中的内容在它前面上屏
      await this.commit();
      return host.insert(m.char);
    }
    if (m.letter) {
      await this.ask({ kind: 'key', name: m.char });
      return;
    }
    // 符号：假名模式下假名上屏，不转汉字；方案里没有的符号 rime 不处理，照原样插入
    if (this.kana) await this.commit();
    const r = await this.ask({ kind: 'char', char: m.char });
    if (r && !r.handled) host.insert(m.char);
  }

  // 输入中的空格键：上屏第一个候选，其余部分仍有候选时停下，由用户继续选，没有候选时随下一次空格原样上屏。
  // 不出候选的模式上屏输入串
  private async space(): Promise<void> {
    const host = this.host;
    if (this.kana) return this.commit();
    for (let i = 0; i < COMMIT_SPACES && host.composing; i++) {
      if (!await this.pressSpace() || host.candidates.length) break;
    }
  }

  // 输入中的回车和编辑键
  private async editInRime(code: KeyCode): Promise<void> {
    if (code === 'Enter') {
      // 不出候选的模式上屏输入串；其余按语言包：交给 rime(日语上屏假名，rime 只上屏光标之前的部分)或上屏字母
      if (this.kana) return this.commit();
      const { pack } = this.host;
      if (pack.engine !== 'rime' || pack.enter !== 'rime') {
        await this.ask({ kind: 'raw' });
        return;
      }
      await this.toEnd();
      await this.ask({ kind: 'key', name: 'Return' });
      return;
    }
    const name = RIME_EDIT[code];
    if (name) await this.ask({ kind: 'key', name });
  }
}
