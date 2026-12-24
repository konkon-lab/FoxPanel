// 手柄输入的规则(纯函数，不涉及页面)：
// 按键 —— 输入按键牌上标示的内容：字母键向输入法发送九宫格的键，数字页插入数字；按下右摇杆删除一个字符。
// 右摇杆 —— 推向一格时选中该格(输入栏预览)，回中时确认；推向空格子时忽略。
// 轮盘 —— 未拼字时为常用标点、发送、空格和 123；拼字时为候选：第一批 7 个加「更多」，之后每批 6 个加「返回」「更多」；
// 数字页为 1、0、.、:、发送、-、空格和「拼音」。输入或删除字母后回到第一批。

import type { CandidateItem, ControllerKind, ImePack, KeyboardAction, KeyboardStatus, PadInput, PadKey } from '@konkon-lab/foxpanel-sdk';
import { PAD_SLOTS } from '../../_shared/pad.ts';
import { T9_GROUPS, T9_KEYS, type T9Digit } from '../../_shared/t9-keys.ts';
import type { KeyLabel, PlateRow, Scene, WheelSlot } from './view.ts';

const FIRST = 7;                           // 第一批候选的个数
const LATER = 6;                           // 之后每批的个数
const MORE_SLOT = 7;                       // 「更多」位于左上
const BACK_SLOT = 6;                       // 「返回」位于正左

type Hand = 'left' | 'right';
// 按键牌上的四个字母键，自上而下：扳机、正面上方的键、正面下方的键、握把
const PLATE_KEYS = ['trigger', 'high', 'low', 'grip'] as const satisfies readonly PadKey[];
// 这四个键各输入九宫格的哪一组(以该组所在键的数字标示，数字页插入的也是它)
const HAND_DIGITS: Readonly<Record<Hand, readonly T9Digit[]>> = { left: ['4', '2', '3', '5'], right: ['6', '8', '9', '7'] };
// 面键的名称：左手 Y、X，右手 B、A；Index 手柄的双手均为 B、A
const FACE: Readonly<Record<Hand, readonly [string, string]>> = { left: ['Y', 'X'], right: ['B', 'A'] };
const faceOf = (hand: Hand, controller: ControllerKind | null): readonly [string, string] => (controller === 'index' ? FACE.right : FACE[hand]);

// 一只手的四个字母键，自上而下：键的名称、对应的字母组、数字页的数字
export function keyRows(hand: Hand, controller: ControllerKind | null): { key: PadKey; label: KeyLabel; text: string; digit: string }[] {
  const [high, low] = faceOf(hand, controller);
  return HAND_DIGITS[hand].map((digit, i) => {
    const key = PLATE_KEYS[i] ?? 'trigger';
    const label: KeyLabel = key === 'high' ? { text: high } : key === 'low' ? { text: low } : { word: key };
    return { key, label, text: T9_GROUPS[digit].letters, digit };
  });
}

const IDLE: readonly WheelSlot[] = [
  { text: '，' }, { text: '。' }, { text: '？' }, { text: '！' }, { word: 'send' }, { text: '～' }, { word: 'space' }, { word: 'digits' },
];
const DIGITS: readonly WheelSlot[] = [
  { text: '1' }, { text: '0' }, { text: '.' }, { text: ':' }, { word: 'send' }, { text: '-' }, { word: 'space' }, { word: 'pinyin' },
];

// 输入法的当前状态(键盘状态中使用的部分)
export interface KbView {
  status: KeyboardStatus;
  composition: string;
  candidates: readonly CandidateItem[];   // 已获取的候选(键盘状态中的候选加上续取的候选)
  more: boolean;                          // 是否还有未获取的候选
  text: string;
}

// 页面自身保存的状态
export interface Flow {
  digits: boolean;                        // 数字页
  batch: number;                          // 候选的批次，从 0 开始
  down: readonly string[];                // 按下的键：「手 键」
  hit: number | null;                     // 右摇杆推向的格
}

export const FLOW: Flow = { digits: false, batch: 0, down: [], hit: null };

// 一个事件的处理结果：新的状态、需发给输入法的操作
export interface Step {
  flow: Flow;
  acts: KeyboardAction[];
}

export const composing = (kb: KbView): boolean => kb.composition !== '' || kb.candidates.length > 0;

// 第 batch 批候选在全部候选中的范围
function range(batch: number): [number, number] {
  const start = batch === 0 ? 0 : FIRST + (batch - 1) * LATER;
  return [start, start + (batch === 0 ? FIRST : LATER)];
}

// 显示第 batch 批所需的候选总数(不足时由页面续取)
export const needed = (batch: number): number => range(batch)[1] + 1;

// 轮盘上的 8 格
export function wheelOf(flow: Flow, kb: KbView): WheelSlot[] {
  if (flow.digits) return [...DIGITS];
  if (!composing(kb)) return [...IDLE];
  const [start, end] = range(flow.batch);
  const items = kb.candidates.slice(start, end).map((c): WheelSlot => ({ text: c.text }));
  const later = kb.candidates.length > end || kb.more;
  const slots: WheelSlot[] = Array.from({ length: PAD_SLOTS }, (_, i) => items[i] ?? null);
  if (flow.batch > 0) slots[BACK_SLOT] = { word: 'back' };
  slots[MORE_SLOT] = later ? { word: 'more' } : null;
  return slots;
}

// 处理手柄输入的一个事件
export function padInput(flow: Flow, kb: KbView, e: PadInput): Step {
  if (e.kind === 'tilt') {
    const wheel = wheelOf(flow, kb);
    if (e.slot !== null) return { flow: { ...flow, hit: wheel[e.slot] ? e.slot : null }, acts: [] };
    if (flow.hit === null) return { flow, acts: [] };
    return pick({ ...flow, hit: null }, kb, flow.hit, wheel);
  }
  const name = `${e.hand} ${e.key}`;
  const down = e.down ? [...flow.down.filter(k => k !== name), name] : flow.down.filter(k => k !== name);
  const next: Flow = { ...flow, down };
  if (!e.down) return { flow: next, acts: [] };
  if (e.key === 'stick') return e.hand === 'right' ? { flow: { ...next, batch: 0, hit: null }, acts: [{ kind: 'key', code: 'Backspace', shift: false }] } : { flow: next, acts: [] };
  const digit = HAND_DIGITS[e.hand][PLATE_KEYS.indexOf(e.key)];
  if (digit === undefined) return { flow: next, acts: [] };
  if (flow.digits) return { flow: next, acts: [{ kind: 'text', text: digit }] };
  return { flow: { ...next, batch: 0, hit: null }, acts: [{ kind: 'key', code: T9_GROUPS[digit].code, shift: false }] };
}

// 确认第 slot 格
function pick(flow: Flow, kb: KbView, slot: number, wheel: readonly WheelSlot[]): Step {
  const s = wheel[slot];
  if (!s) return { flow, acts: [] };
  if ('word' in s) {
    switch (s.word) {
      case 'more': return { flow: { ...flow, batch: flow.batch + 1 }, acts: [] };
      case 'back': return { flow: { ...flow, batch: Math.max(0, flow.batch - 1) }, acts: [] };
      case 'digits': return { flow: { ...flow, digits: true }, acts: [] };
      case 'pinyin': return { flow: { ...flow, digits: false }, acts: [] };
      case 'send': return { flow, acts: [{ kind: 'send' }] };
      case 'space': return { flow, acts: [{ kind: 'text', text: ' ' }] };
    }
  }
  if (!flow.digits && composing(kb)) {
    const item = kb.candidates[range(flow.batch)[0] + slot];
    return item ? { flow: { ...flow, batch: 0 }, acts: [{ kind: 'select', index: item.index }] } : { flow, acts: [] };
  }
  return { flow, acts: [{ kind: 'text', text: s.text }] };
}

// 左右两块按键牌；controller 为已连接手柄的种类(决定面键的名称)
export function platesOf(flow: Flow, controller: ControllerKind | null): [PlateRow[], PlateRow[]] {
  const plate = (hand: Hand): PlateRow[] => keyRows(hand, controller).map(({ key, label, text, digit }) => (
    { key: label, text: flow.digits ? digit : text, down: flow.down.includes(`${hand} ${key}`) }
  ));
  return [plate('left'), plate('right')];
}

// 手柄输入使用的语言：packs(已启用的语言)中布局名为 t9-keys 的；当前语言 lang 是其中一种时为它，
// 否则为语言面板顺序中的第一种；一种都没有时为 null
export function t9Of(packs: readonly ImePack[], lang: string): ImePack | null {
  const all = packs.filter(p => p.layoutName === T9_KEYS);
  return all.find(p => p.id === lang) ?? all[0] ?? null;
}

// 输入引擎的状态在输入栏中的提示
const NOTICES: Readonly<Record<KeyboardStatus, Scene['notice']>> = { deploying: 'notReady', ready: null, failed: 'failed' };

// 当前的画面；controller 为已连接手柄的种类
export function sceneOf(flow: Flow, kb: KbView, hints: boolean, t9: boolean, controller: ControllerKind | null): Scene {
  const wheel = wheelOf(flow, kb);
  const shown = flow.hit === null ? null : wheel[flow.hit] ?? null;
  const preview = shown && 'text' in shown && !flow.digits && composing(kb) ? shown.text : '';
  return {
    hints, plates: platesOf(flow, controller), wheel, hit: shown ? flow.hit : null, middle: flow.digits ? '' : kb.composition, text: kb.text, preview,
    notice: t9 ? NOTICES[kb.status] : 'noT9',
  };
}
