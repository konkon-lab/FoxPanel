// 外接输入引擎(远程服务 keyboard-engine)的语言：按键交给提供方，输入串、候选和上屏文字采用提供方返回的结果；
// 非调用引起的变化通过其状态中的 update 传递。

import type { CandidateSlice, KeyboardEngineCalls, KeyboardEngineResult, KeyboardEngineState, KeyboardEngineUpdate, KeyCode, Remote } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import { candidateIndex, COMMIT_SPACES, NO_MORE, type EngineHost, type InputEngine } from './engine.ts';
import { inputOf, readEngineResult, readSlice } from './external.ts';
import type { KeyMeaning } from './keys.ts';

// 远程服务 keyboard-engine 的把手中引擎用的部分
export type EngineRemote = Pick<Remote<KeyboardEngineState, KeyboardEngineCalls>, 'provider' | 'call'>;

export class ExternalEngine implements InputEngine {
  readonly status = 'ready';
  private readonly remote: EngineRemote;
  private readonly host: EngineHost;
  private followed: string | null = null;              // 序号 used 所属的提供方
  private readonly used = new Map<string, number>();   // 提供方一侧的语言 id → 用过的最后一份结果的序号

  constructor(remote: EngineRemote, host: EngineHost) {
    this.remote = remote;
    this.host = host;
  }

  // 当前语言在提供方一侧的 id；当前语言不是生效的提供方给的(提供方更换、语言已移除)时为 null
  private get input(): string | null {
    const { provider } = this.remote;
    return provider === null ? null : inputOf(provider, this.host.pack.id);
  }

  // 提供方或它发布的状态变化；update = 状态中最近一次自己发生的变化，属于当前语言时采用。
  // 提供方更换(含撤销、重新登记)后序号重新计数，它的状态中已有的变化是之前留下的，仅记录序号
  follow(provider: string | null, update: KeyboardEngineUpdate | null): void {
    if (provider !== this.followed) {
      this.followed = provider;
      this.used.clear();
      if (update) this.used.set(update.input, update.revision);
    } else if (update && update.input === this.input) {
      this.apply(update.input, update);
    }
  }

  // 采用当前语言的一份结果：调用的回执和 update 到达顺序不限，序号不新于已采用的结果时丢弃
  private apply(input: string, result: KeyboardEngineResult): void {
    if (result.revision <= (this.used.get(input) ?? 0)) return;
    this.used.set(input, result.revision);
    this.host.show(result.composition, result.compositionCaret, result.candidates, result.next);
    if (result.commit) this.host.insert(result.commit);
  }

  // 发出一次调用，返回结果；结果属于语言 input 时采用，input 为 null 时不采用。出错或返回格式不正确时返回 null
  private async take(input: string | null, call: () => Promise<unknown>): Promise<KeyboardEngineResult | null> {
    try {
      const result = readEngineResult(await call());
      if (result && input !== null) this.apply(input, result);
      return result;
    } catch (e) {
      this.host.log(`keyboard-engine: ${errorText(e)}`, 'warn');
      return null;
    }
  }

  // 就当前语言发出一次调用并采用其结果；当前语言没有提供方时不发出，返回 null
  private async ask(call: (input: string) => Promise<unknown>): Promise<KeyboardEngineResult | null> {
    const { input } = this;
    return input === null ? null : this.take(input, () => call(input));
  }

  private press(code: KeyCode): Promise<KeyboardEngineResult | null> {
    return this.ask(input => this.remote.call('key', input, code));
  }

  use(): void {
    // 会话在第一个键交给提供方时才开始
  }

  async key(code: KeyCode, shift: boolean, m: KeyMeaning | null): Promise<void> {
    const host = this.host;
    if (shift && m) {
      // Shift 打出的字符直接插入，输入中的内容在它前面上屏
      await this.commit();
      return host.insert(m.char);
    }
    if (m?.digit && host.composing) {
      const c = host.candidates[candidateIndex(m.char)];
      if (c) return this.select(c.index);
    }
    // 不在输入中：数字、空格直接插入，编辑键对着输入框
    if (!host.composing && (!m || m.digit || m.char === ' ')) return m ? host.insert(m.char) : host.editKey(code);
    const result = await this.press(code);
    // 提供方未处理的可输入字符键按原字符插入；输入中的编辑键仅交给提供方，清空输入串的那次按键不影响输入框
    if (m && result && !result.handled && !host.composing) host.insert(m.char);
  }

  async select(index: number): Promise<void> {
    await this.ask(input => this.remote.call('select', input, index));
  }

  // 上屏第一个候选(剩下没有候选的部分也一起上屏)
  async commit(): Promise<void> {
    for (let i = 0; i < COMMIT_SPACES && this.host.composing; i++) {
      const result = await this.press('Space');
      if (!result?.handled || result.candidates.length) break;
    }
  }

  async discard(): Promise<void> {
    if (!this.host.composing) return;
    await this.ask(input => this.remote.call('cancel', input));
    this.host.show('', 0, []);
  }

  // 结束提供方的会话，并丢弃未完成的输入。语言已从列表中移除时会话仍在，同样通知提供方
  async release(): Promise<void> {
    if (this.remote.provider !== null) await this.take(this.input, () => this.remote.call('reset'));
    this.host.show('', 0, []);
  }

  async more(after: number, limit: number): Promise<CandidateSlice> {
    const { input } = this;
    if (input === null || !this.host.composing) return NO_MORE;
    return readSlice(await this.remote.call('candidateSlice', input, after, limit), after) ?? NO_MORE;
  }
}
