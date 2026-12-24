// 输入引擎：负责一种语言的输入串和候选。四种：直接打字母(engine-direct.ts)、rime(engine-rime.ts)、内置韩文(engine-hangul.ts)、
// 外接输入引擎(engine-external.ts)。键盘流程(keyboard.ts)按当前语言和模式选一个，引擎的方法都在它的操作队列里执行。

import type { CandidateItem, CandidateSlice, ImePack, KeyboardStatus, KeyCode, MainContext, PackMode } from '@konkon-lab/foxpanel-sdk';
import type { KeyMeaning } from './keys.ts';

// 键盘流程给引擎用的部分
export interface EngineHost {
  readonly pack: ImePack;                          // 当前语言
  readonly mode: PackMode;                         // 当前语言的模式
  readonly composition: string;                    // 显示着的输入串
  readonly candidates: readonly CandidateItem[];   // 显示着的候选
  readonly composing: boolean;                     // 存在未完成的输入
  // 替换显示的输入串和候选，不发布状态；next = 候选未完整提供时继续获取的起始位置
  show(composition: string, caret: number, candidates: CandidateItem[], next?: number | null): void;
  insert(text: string, emit?: boolean): void;      // 文字插入输入框；emit 为 false 时不推状态
  editKey(code: KeyCode): Promise<void> | void;    // 输入框里的编辑键
  emit(): void;                                    // 推状态
  log: MainContext['log'];
}

export interface InputEngine {
  readonly status: KeyboardStatus;                 // 能否使用
  use(): Promise<void> | void;                     // 当前语言和模式由它处理：确定当前语言和模式之后调用(换语言、换模式、刷新)
  // 一个键(Tab 除外)；m = 可打字的键打出的字符，功能键为 null
  key(code: KeyCode, shift: boolean, m: KeyMeaning | null): Promise<void> | void;
  select(index: number): Promise<void> | void;     // 选候选
  commit(): Promise<void> | void;                  // 结束输入：没打完的上屏
  discard(): Promise<void> | void;                 // 丢弃没打完的输入
  release(): Promise<void> | void;                 // 键盘暂不使用该引擎(面板收起、更换引擎或语言)时释放其占用的资源
  more(after: number, limit: number): Promise<CandidateSlice> | CandidateSlice;   // 从 after 往后续取候选
}

// 结束输入时最多按几次空格：第一次上屏第一个候选，之后每次上屏一段没有候选的输入
export const COMMIT_SPACES = 8;

// 数字键选第几个候选(从 0 数)：1–9 是前九个，0 是第十个
export const candidateIndex = (digit: string): number => (Number(digit) || 10) - 1;

// 候选都在状态里的引擎续取到的：空的一段
export const NO_MORE: CandidateSlice = { items: [], next: null };
