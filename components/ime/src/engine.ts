// 输入引擎：负责一种语言的输入串和候选。四种：直接打字母(engine-direct.ts)、rime(engine-rime.ts)、内置韩文(engine-hangul.ts)、
// 外接输入引擎(engine-external.ts)。键盘流程(keyboard.ts)按当前语言和模式选一个，引擎的方法都在它的操作队列里执行。

import type { CandidateItem, CandidateSlice, ImePack, KeyboardStatus, KeyCode, MainContext, PackMode } from '@konkon-lab/foxpanel-sdk';
import type { KeyMeaning } from './keys.ts';

// 输入串的读法(一种按键对应几种读法的语言)
export interface Readings {
  options: string[];        // 输入串里第一个读法未固定的音节可选的读法
  current: number | null;   // 输入串正在使用的是其中第几个；均不是时为 null
  fixed: number;            // 输入串开头到读法已固定的音节为止的长度(UTF-16)；没有已固定的音节时为 0
}

// 不区分读法的引擎和语言
export const NO_READINGS: Readings = { options: [], current: null, fixed: 0 };

// 键盘流程给引擎用的部分。引擎只改状态，一个操作结束时由操作队列统一发布
export interface EngineHost {
  readonly pack: ImePack;                          // 当前语言
  readonly mode: PackMode;                         // 当前语言的模式
  readonly composition: string;                    // 显示着的输入串
  readonly candidates: readonly CandidateItem[];   // 显示着的候选
  readonly composing: boolean;                     // 存在未完成的输入
  // 替换显示的输入串、候选和读法；next = 候选未完整提供时继续获取的起始位置；不给读法时为 NO_READINGS
  show(composition: string, caret: number, candidates: CandidateItem[], next?: number | null, readings?: Readings): void;
  insert(text: string): void;                      // 文字插入输入框
  commit(text: string): void;                      // 引擎转换出的文字上屏：插入输入框，这次操作结束时据此给出联想词
  editKey(code: KeyCode): Promise<void> | void;    // 输入框里的编辑键
  log: MainContext['log'];
}

export interface InputEngine {
  readonly status: KeyboardStatus;                 // 能否使用
  use(): Promise<void> | void;                     // 当前语言和模式由它处理：确定当前语言和模式之后调用(换语言、换模式、刷新)
  // 一个键(Tab 除外)；m = 可打字的键打出的字符，功能键为 null
  key(code: KeyCode, shift: boolean, m: KeyMeaning | null): Promise<void> | void;
  select(index: number): Promise<void> | void;     // 选候选
  spell(index: number): Promise<void> | void;      // 选用第 index 个可选读法；不给读法的引擎不处理
  commit(): Promise<void> | void;                  // 结束输入：未完成的内容全部上屏，返回后没有未完成的输入
  discard(): Promise<void> | void;                 // 丢弃没打完的输入
  release(): Promise<void> | void;                 // 键盘暂不使用该引擎(面板收起、更换引擎或语言)时释放其占用的资源
  more(after: number, limit: number): Promise<CandidateSlice> | CandidateSlice;   // 从 after 往后续取候选
}

// 结束输入时最多按几次空格。rime 的语言在光标位于输入串末尾时至多两次：一次确认第一个候选(整句，到第一段无法转换的输入为止)，
// 一次连同其余部分原样上屏；其余次数留给外接输入引擎，按满仍未结束的是空格另有含义的引擎
export const COMMIT_SPACES = 8;

// 显示着的输入串原样插入输入框，引擎里的输入由 discard 丢弃
export async function commitShown(host: EngineHost, discard: () => Promise<void> | void): Promise<void> {
  if (!host.composing) return;
  const shown = host.composition;
  await discard();
  host.insert(shown);
}

// 以空格结束输入(rime 和外接输入引擎)：逐次按空格直到没有未完成的输入，引擎在整串转换完时才交出上屏的文字。
// space 按一次空格，返回引擎是否处理了它；未处理或按满 COMMIT_SPACES 次时，剩余的输入照显示的样子上屏
export async function commitBySpace(host: EngineHost, space: () => Promise<boolean>, discard: () => Promise<void> | void): Promise<void> {
  for (let i = 0; i < COMMIT_SPACES && host.composing; i++) {
    if (!await space()) break;
  }
  await commitShown(host, discard);
}

// 数字键选第几个候选(从 0 数)：1–9 是前九个，0 是第十个
export const candidateIndex = (digit: string): number => (Number(digit) || 10) - 1;

// 没有候选可续取时的结果：空的一段
export const NO_MORE: CandidateSlice = { items: [], next: null };
