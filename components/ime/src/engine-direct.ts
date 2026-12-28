// 直接打字母(模式写了 direct，或一种语言都没有时)：可打字的键原样插入，编辑键作用于输入框。没有输入串和候选。

import type { CandidateSlice, KeyCode } from '@konkon-lab/foxpanel-sdk';
import { NO_MORE, type EngineHost, type InputEngine } from './engine.ts';
import type { KeyMeaning } from './keys.ts';

export class DirectEngine implements InputEngine {
  readonly status = 'ready';
  private readonly host: EngineHost;

  constructor(host: EngineHost) {
    this.host = host;
  }

  use(): void {
    // 无需准备
  }

  key(code: KeyCode, _shift: boolean, m: KeyMeaning | null): Promise<void> | void {
    return m ? this.host.insert(m.char) : this.host.editKey(code);
  }

  select(): void {
    // 没有候选
  }

  spell(): void {
    // 没有可选的读法
  }

  commit(): void {
    // 没有未完成的输入
  }

  discard(): void {
    // 没有未完成的输入
  }

  release(): void {
    // 无需释放的资源
  }

  more(): CandidateSlice {
    return NO_MORE;
  }
}
