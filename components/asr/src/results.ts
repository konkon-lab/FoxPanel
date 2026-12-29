// 所选识别服务发布的状态的处理：按序号去重，依据结果所属的识别及是否说完，决定显示、插入或忽略。
// 仅计算待执行的操作，不访问总线和通道。

import type { RecognizerState } from '@konkon-lab/foxpanel-sdk';
import { isCount, isObject } from '../../_shared/util.ts';
import { shape, type Mode } from './punctuation.ts';

// 读取状态时语音输入组件的当前情况
export interface Now {
  session: number;     // 当前识别(最近开始的识别)的编号
  floor: number;       // 仅采用编号不小于该值的结果
  on: boolean;         // 在语音输入
  autoSend: boolean;   // 说完自动发送
  mode: Mode;          // 标点方式
  before: string | null;   // 输入框光标之前的文字；键盘没有状态、有选区或有输入中的内容时为 null
}

// 键盘状态里输入框光标之前的文字；状态不合约定、有选区或有输入中的内容时为 null
export function textBefore(raw: unknown): string | null {
  if (!isObject(raw)) return null;
  const { text, caret, selStart, selEnd, composition } = raw;
  if (typeof text !== 'string' || !isCount(caret) || selStart !== selEnd || composition !== '') return null;
  return text.slice(0, caret);
}

// 读完一份状态要做的事，按先后做
export type Step =
  | { kind: 'dictated'; text: string; final: boolean }   // 当前识别的一句：未说完的由键盘显示(为空时清除正在显示的半句)，说完的由键盘清除半句后插入
  | { kind: 'insert'; text: string }                     // 此前识别的说完的一句：插入输入框，不影响正在显示的半句
  | { kind: 'send' }                                     // 发送
  | { kind: 'failed' }                                   // 识别服务已自行停止当前识别或无法开始
  | { kind: 'warn'; text: string };                      // 记一行警告

// 别的组件发布的状态收窄；不合约定的为 null
export function readState(raw: unknown): RecognizerState | null {
  if (!isObject(raw)) return null;
  const { audio, seq, session, text, final, failed, done } = raw;
  if (typeof audio !== 'boolean' || !isCount(seq) || !isCount(session) || !isCount(failed) || !isCount(done)) return null;
  if (typeof text !== 'string' || typeof final !== 'boolean') return null;
  return { audio, seq, session, text, final, failed, done };
}

// 依次读取所选识别服务的状态。没有新结果的发布(如 failed 变化)序号不变，因此记录已处理到的序号
export class Results {
  private seq = 0;          // 用到了第几条结果
  private first = true;     // 下一份状态是本次登记后的首份状态：仅记录序号，不采用其结果
  private skipped = false;  // 序号跳了不止 1 的警告记过了
  private back = false;     // 序号变小的警告记过了
  // 最近插入的一句和它句末被移除的标点；该句没有移除标点或已发送时为 null
  private last: { text: string; cut: string } | null = null;

  // raw = 所选识别服务的状态；不可用时为 null
  read(raw: unknown, now: Now): Step[] {
    if (raw === null || raw === undefined) {
      this.seq = 0;
      this.first = true;
      this.last = null;
      return [];
    }
    const state = readState(raw);
    if (!state) return [];
    const steps: Step[] = [];
    if (this.first) {
      this.first = false;
      this.seq = state.seq;
    } else if (state.seq > this.seq) {
      if (state.seq > this.seq + 1 && !this.skipped) {
        this.skipped = true;
        steps.push({ kind: 'warn', text: `results skipped: seq ${this.seq} -> ${state.seq}` });
      }
      this.seq = state.seq;
      steps.push(...this.use(state, now));
    } else if (state.seq < this.seq && !this.back) {
      this.back = true;
      steps.push({ kind: 'warn', text: `seq went back: ${this.seq} -> ${state.seq}` });
    }
    if (now.on && state.failed === now.session) steps.push({ kind: 'failed' });
    return steps;
  }

  // 一条没用过的结果要做的事：编号在 floor 和当前这一次之间的才用，文字按标点方式处理。没说完的只在是当前这一次并且在语音输入时交给键盘显示；
  // 说完的非空一句，当前这一次的(含已停止的)以 dictated 交给键盘，更早的以 insert 插入，新一次识别正在显示的半句保持不变；启用自动发送时随后发送。
  // 输入框光标之前仍以最近插入的一句结尾时，该句句末被移除的标点补在这一句之前
  private use(state: RecognizerState, now: Now): Step[] {
    if (state.session < now.floor || state.session > now.session) return [];
    const { text, cut } = shape(state.text.trim(), now.mode, state.final);
    const lead = text && this.last && now.before?.endsWith(this.last.text) ? this.last.cut : '';
    const current = state.session === now.session;
    if (!state.final) return now.on && current ? [{ kind: 'dictated', text: lead + text, final: false }] : [];
    if (!text) return [];
    const steps: Step[] = [current ? { kind: 'dictated', text: lead + text, final: true } : { kind: 'insert', text: lead + text }];
    if (now.autoSend) steps.push({ kind: 'send' });
    this.last = cut && !now.autoSend ? { text, cut } : null;
    return steps;
  }
}
