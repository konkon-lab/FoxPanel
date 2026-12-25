// rime 的语言：键交给 rime(工作线程)，按语言和模式处理它回来的输入串、候选和上屏文字；直接打字母的模式不经过 rime。

import type { CandidateSlice, KeyCode } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import type { ImePort } from './client.ts';
import { candidateIndex, COMMIT_SPACES, NO_MORE, type EngineHost, type InputEngine } from './engine.ts';
import type { KeyMeaning } from './keys.ts';
import type { ImeResult, SessionRequest } from './protocol.ts';
import type { RimePaths } from './rime.ts';

// 输入串里的编辑键 → rime 键名
const RIME_EDIT: Partial<Record<KeyCode, string>> = {
  Backspace: 'BackSpace', Delete: 'Delete', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Home', Home: 'Home', ArrowDown: 'End',
};

// rime 的状态：没启动 / 部署中 / 能用 / 初始化失败(之后一直不能用)
export type EngineState = 'off' | 'starting' | 'ready' | 'failed';

// 平假名 → 片假名(两个区块里同一个音相差 0x60)
const toKatakana = (s: string): string => s.replace(/[ぁ-ゖ]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60));

export class RimeEngine implements InputEngine {
  state: EngineState = 'off';   // 启动和部署由键盘流程安排，状态由它改
  private readonly ime: ImePort;
  private readonly host: EngineHost;

  constructor(ime: ImePort, host: EngineHost) {
    this.ime = ime;
    this.host = host;
  }

  get ready(): boolean {
    return this.state === 'ready';
  }

  // 当前语言用的 rime 方案；直接打字母的模式、别的引擎的语言为 null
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
    return !!this.host.mode.output && !!this.schema;
  }

  private get katakana(): boolean {
    return this.kana && this.host.mode.output === 'katakana';
  }

  // 初始化 rime 并部署词库(首次较慢)，按当前语言选方案，清理用户词库
  async init(paths: RimePaths): Promise<void> {
    await this.ime.request({ kind: 'init', paths, schema: this.schema, switches: this.switches });
    await this.dropEmoji();
  }

  // 从用户词库里删除含 emoji 的词：rime 把用过的词排在前面，空格上屏的会是候选列表没有列出的词。出错时 rime 仍可使用
  private async dropEmoji(): Promise<void> {
    try {
      const { count, failed } = await this.ime.dropEmoji();
      if (count) this.host.log(`ime removed ${count} user words with emoji`);
      if (failed.length) this.host.log(`ime user words: cannot open ${failed.join(', ')}`, 'warn');
    } catch (e) {
      this.host.log(`ime user words: ${errorText(e)}`, 'warn');
    }
  }

  // 重新部署(装上 / 卸载语言包后)
  deploy(): Promise<ImeResult> {
    return this.ime.request({ kind: 'deploy' });
  }

  // 把词库文件导入一个方案的用户词库，返回条数(失败为 -1)
  importDict(dict: string, file: string): Promise<number> {
    return this.ime.importDict(dict, file);
  }

  // 结束 rime 和它的工作线程，线程退出后返回
  stop(): Promise<void> {
    return this.ime.stop();
  }

  private apply(r: ImeResult): void {
    const katakana = this.katakana;
    this.host.show(katakana ? toKatakana(r.composition) : r.composition, r.compositionCaret, this.kana ? [] : r.candidates);
    if (r.commit) this.host.insert(katakana ? toKatakana(r.commit) : r.commit, false);
    this.host.emit();
  }

  // 发请求并应用结果，返回结果；rime 不能用或出错返回 null
  private async ask(req: SessionRequest): Promise<ImeResult | null> {
    if (!this.ready) return null;
    try {
      const r = await this.ime.request(req);
      this.apply(r);
      return r;
    } catch (e) {
      this.host.log(`ime: ${errorText(e)}`, 'warn');
      return null;
    }
  }

  // 选择方案和开关；直接输入字母的模式下清除 rime 中未完成的输入
  async use(): Promise<void> {
    const schema = this.schema;
    if (schema) await this.ask({ kind: 'schema', id: schema, switches: this.switches });
    else if (this.host.composing) await this.ask({ kind: 'clear' });
  }

  // 直接打字母的模式直接插入；rime 方案里可打字的键和编辑键分开处理
  key(code: KeyCode, shift: boolean, m: KeyMeaning | null): Promise<void> | void {
    const { pack } = this.host;
    if (pack.engine !== 'rime' || !this.schema) return m ? this.host.insert(m.char) : this.host.editKey(code);
    if (m) return pack.latin ? this.typeLatin(m) : this.typeInRime(m, shift);
    return this.host.composing ? this.editInRime(code) : this.host.editKey(code);
  }

  async select(index: number): Promise<void> {
    await this.ask({ kind: 'select', index });
  }

  // 上屏第一个候选(剩下没有候选的部分也一起上屏)；不出候选的模式上屏输入串
  async commit(): Promise<void> {
    const host = this.host;
    if (!host.composing) return;
    if (this.kana) {
      const kana = host.composition;
      await this.ask({ kind: 'clear' });
      return host.insert(kana);
    }
    for (let i = 0; i < COMMIT_SPACES && host.composing; i++) {
      await this.ask({ kind: 'key', name: 'space' });
      if (host.candidates.length) break;
    }
  }

  async discard(): Promise<void> {
    if (this.host.composing) await this.ask({ kind: 'clear' });
  }

  release(): void {
    // 无需释放的资源
  }

  more(): CandidateSlice {
    return NO_MORE;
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
    if (space) return this.commit();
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

  // 输入中的回车和编辑键
  private async editInRime(code: KeyCode): Promise<void> {
    if (code === 'Enter') {
      // 不出候选的模式上屏输入串；其余按语言包：交给 rime(日语上屏假名)或上屏字母
      if (this.kana) return this.commit();
      const { pack } = this.host;
      await this.ask(pack.engine === 'rime' && pack.enter === 'rime' ? { kind: 'key', name: 'Return' } : { kind: 'raw' });
      return;
    }
    const name = RIME_EDIT[code];
    if (name) await this.ask({ kind: 'key', name });
  }
}
