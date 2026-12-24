// 内置韩文的语言：两套式拼字(korean.ts)，韩文汉字模式下出汉字候选。不经过 rime。

import type { CandidateSlice, KeyCode } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import { candidateIndex, NO_MORE, type EngineHost, type InputEngine } from './engine.ts';
import { jamoOf } from './hangul.ts';
import { HanjaDict } from './hanja.ts';
import type { KeyMeaning } from './keys.ts';
import { KoreanInput, type KoCandidate } from './korean.ts';

export class HangulEngine implements InputEngine {
  readonly status = 'ready';
  private readonly host: EngineHost;
  private readonly dict: HanjaDict;
  private readonly ko: KoreanInput;
  private picks: KoCandidate[] = [];   // 当前显示的候选，下标即候选的 index

  // hanjaFile = 韩文汉字词库
  constructor(hanjaFile: string, host: EngineHost) {
    this.host = host;
    this.dict = new HanjaDict(hanjaFile);
    this.ko = new KoreanInput(this.dict);
  }

  // 把在拼的输入串和它的汉字候选显示出来
  private show(): void {
    this.picks = this.ko.candidates();
    const composition = this.ko.composition;
    this.host.show(composition, composition.length, this.picks.map((c, index) => ({ index, text: c.text })));
  }

  // 结束输入，返回整个输入串
  private flush(): string {
    const text = this.ko.flush();
    this.show();
    return text;
  }

  // 根据模式决定是否提供汉字候选，汉字模式下预先读取词库
  use(): void {
    this.ko.hanja = this.host.mode.id === 'hanja';
    if (this.ko.hanja) void this.dict.preload().catch((e: unknown) => this.host.log(`hanja dict: ${errorText(e)}`, 'warn'));
    this.show();
  }

  key(code: KeyCode, shift: boolean, m: KeyMeaning | null): Promise<void> | void {
    const host = this.host;
    const jamo = m?.letter ? jamoOf(m.char, shift) : null;
    if (jamo) {
      const done = this.ko.letter(jamo);
      this.show();
      return done ? host.insert(done) : host.emit();
    }
    if (m?.digit && host.candidates.length) return this.select(candidateIndex(m.char));
    if (m) return host.insert(this.flush() + m.char);
    if (code === 'Backspace' && this.ko.backspace()) {
      this.show();
      return host.emit();
    }
    if (code === 'Enter' && host.composing) return host.insert(this.flush());
    const pending = this.flush();
    if (pending) host.insert(pending, false);
    return host.editKey(code);
  }

  select(index: number): void {
    const c = this.picks[index];
    if (!c) return;
    const text = this.ko.pick(c);
    this.show();
    this.host.insert(text);
  }

  // 上屏整个输入串
  commit(): void {
    if (this.host.composing) this.host.insert(this.flush());
  }

  discard(): void {
    if (this.ko.composition) this.flush();
  }

  release(): void {
    // 无需释放的资源
  }

  more(): CandidateSlice {
    return NO_MORE;
  }
}
