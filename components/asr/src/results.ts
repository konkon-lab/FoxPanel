// 所选识别服务发布的状态的处理：按序号去重，依据结果所属的识别及是否说完，决定显示、插入或忽略。
// 仅计算待执行的操作，不访问总线和通道。

import type { RecognizerState } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';

// 读取状态时语音输入组件的当前情况
export interface Now {
  session: number;     // 当前识别(最近开始的识别)的编号
  floor: number;       // 仅采用编号不小于该值的结果
  on: boolean;         // 在语音输入
  autoSend: boolean;   // 说完自动发送
}

// 读完一份状态要做的事，按先后做
export type Step =
  | { kind: 'dictated'; text: string }   // 交给键盘显示：本句目前的内容，为空时清除正在显示的半句
  | { kind: 'insert'; text: string }     // 插入输入框：说完的一句
  | { kind: 'send' }                     // 发送
  | { kind: 'failed' }                   // 识别服务已自行停止当前识别或无法开始
  | { kind: 'warn'; text: string };      // 记一行警告

const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

// 别的组件发布的状态收窄；不合约定的为 null
export function readState(raw: unknown): RecognizerState | null {
  if (!isObject(raw)) return null;
  const { audio, seq, session, text, final, failed } = raw;
  if (typeof audio !== 'boolean' || !count(seq) || !count(session) || !count(failed) || typeof text !== 'string' || typeof final !== 'boolean') return null;
  return { audio, seq, session, text, final, failed };
}

// 依次读取所选识别服务的状态。名单因其他提供方发布或顺序变化时会重复给出同一份状态，因此记录已处理到的序号
export class Results {
  private seq = 0;          // 用到了第几条结果
  private first = true;     // 下一份状态是本次登记后的首份状态：仅记录序号，不采用其结果
  private skipped = false;  // 序号跳了不止 1 的警告记过了
  private back = false;     // 序号变小的警告记过了

  // raw = 所选识别服务在名单中的状态；不在名单中或尚未发布时为 null
  read(raw: unknown, now: Now): Step[] {
    if (raw === null || raw === undefined) {
      this.seq = 0;
      this.first = true;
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
      steps.push(...use(state, now));
    } else if (state.seq < this.seq && !this.back) {
      this.back = true;
      steps.push({ kind: 'warn', text: `seq went back: ${this.seq} -> ${state.seq}` });
    }
    if (now.on && state.failed === now.session) steps.push({ kind: 'failed' });
    return steps;
  }
}

// 一条没用过的结果要做的事：编号在 floor 和当前这一次之间的才用。没说完的只在是当前这一次并且在语音输入时交给键盘显示；
// 说完的非空一句均以 insert 插入(键盘已停止语音输入时同样接收)；属于当前识别且正在语音输入时先清除正在显示的半句，启用自动发送时随后发送
function use(state: RecognizerState, now: Now): Step[] {
  if (state.session < now.floor || state.session > now.session) return [];
  const text = state.text.trim();
  const live = now.on && state.session === now.session;
  if (!state.final) return live ? [{ kind: 'dictated', text }] : [];
  if (!text) return [];
  const steps: Step[] = live ? [{ kind: 'dictated', text: '' }, { kind: 'insert', text }] : [{ kind: 'insert', text }];
  if (now.autoSend) steps.push({ kind: 'send' });
  return steps;
}
