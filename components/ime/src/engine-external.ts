// 外接输入引擎(远程服务 keyboard-engine)的语言：按键交给提供方，输入串、候选和上屏文字采用提供方返回的结果；
// 非调用引起的变化通过其状态中的 update 传递。

import type { CandidateSlice, KeyboardEngineResult, KeyCode } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import { candidateIndex, COMMIT_SPACES, NO_MORE, type EngineHost, type InputEngine } from './engine.ts';
import { readEngineResult, readSlice } from './external.ts';
import type { KeyMeaning } from './keys.ts';

// 交给提供方的一次调用
export type EngineRequest =
  | { kind: 'key'; code: KeyCode }
  | { kind: 'select'; index: number }
  | { kind: 'candidateSlice'; after: number; limit: number }
  | { kind: 'cancel' }
  | { kind: 'reset' };

// 将一次调用交给提供方并返回其结果(未收窄)；pack = 语言 id，不属于外接输入引擎当前提供的语言时返回 null
export type EngineCall = (pack: string, request: EngineRequest) => Promise<unknown>;

export class ExternalEngine implements InputEngine {
  readonly status = 'ready';
  private readonly call: EngineCall;
  private readonly host: EngineHost;
  private readonly used = new Map<string, number>();   // 语言 id → 用过的最后一份结果的序号

  constructor(call: EngineCall, host: EngineHost) {
    this.call = call;
    this.host = host;
  }

  // 采用一份结果：调用的回执和 update 到达顺序不限，序号不新于已采用的结果时丢弃
  private apply(result: KeyboardEngineResult): void {
    const pack = this.host.pack.id;
    if (result.revision <= (this.used.get(pack) ?? 0)) return;
    this.used.set(pack, result.revision);
    this.host.show(result.composition, result.compositionCaret, result.candidates, result.next);
    if (result.commit) this.host.insert(result.commit, false);
    this.host.emit();
  }

  // 发出调用并采用其结果，返回结果；提供方不存在、出错或返回格式不正确时返回 null
  private async ask(request: EngineRequest): Promise<KeyboardEngineResult | null> {
    try {
      const result = readEngineResult(await this.call(this.host.pack.id, request));
      if (result) this.apply(result);
      return result;
    } catch (e) {
      this.host.log(`keyboard-engine: ${errorText(e)}`, 'warn');
      return null;
    }
  }

  // 提供方自己发生的变化(当前语言的)
  update(result: KeyboardEngineResult): void {
    this.apply(result);
  }

  // 提供方变更(含注销、重新登记)：已记录的序号作废，新提供方的序号重新计数。seen = 其状态中已有的变化，
  // 属于上一位使用者，仅记录序号不采用
  restart(seen: { pack: string; revision: number } | null): void {
    this.used.clear();
    if (seen) this.used.set(seen.pack, seen.revision);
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
    const result = await this.ask({ kind: 'key', code });
    // 提供方未处理的可输入字符键按原字符插入；输入中的编辑键仅交给提供方，清空输入串的那次按键不影响输入框
    if (m && result && !result.handled && !host.composing) host.insert(m.char);
  }

  async select(index: number): Promise<void> {
    await this.ask({ kind: 'select', index });
  }

  // 上屏第一个候选(剩下没有候选的部分也一起上屏)
  async commit(): Promise<void> {
    for (let i = 0; i < COMMIT_SPACES && this.host.composing; i++) {
      const result = await this.ask({ kind: 'key', code: 'Space' });
      if (!result?.handled || result.candidates.length) break;
    }
  }

  async discard(): Promise<void> {
    if (!this.host.composing) return;
    await this.ask({ kind: 'cancel' });
    this.host.show('', 0, []);
  }

  // 结束提供方的会话，并丢弃未完成的输入
  async release(): Promise<void> {
    await this.ask({ kind: 'reset' });
    this.host.show('', 0, []);
  }

  async more(after: number, limit: number): Promise<CandidateSlice> {
    if (!this.host.composing) return NO_MORE;
    return readSlice(await this.call(this.host.pack.id, { kind: 'candidateSlice', after, limit })) ?? NO_MORE;
  }
}
