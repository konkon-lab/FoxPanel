// 手柄输入的规则(纯函数，不涉及页面)：
// 按键 —— 输入按键牌上标示的内容：字母键向输入法发送九宫格的键，数字页插入数字；按下右摇杆删除一个字符。
// 右摇杆 —— 推向一格时选中该格(输入栏预览)，回中时确认；推向空格子时忽略。
// 轮盘 —— 未拼字时为常用标点、发送、空格和 123；拼字时为候选：第一批 7 个加「更多」，之后每批 6 个加「返回」「更多」；
// 数字页为 1、0、.、:、发送、-、空格和「拼音」。输入或删除字母后回到第一批。

import type { CandidateItem, ControllerKind, ImePack, KeyboardAction, KeyCode, PadInput, PadKey } from '@konkon-lab/foxpanel-sdk';
import { SLOTS, type PlateRow, type Scene, type WheelSlot } from './view.ts';

export const T9_SCHEMA = 't9_pinyin';     // 九宫格拼音的 rime 方案
const FIRST = 7;                           // 第一批候选的个数
const LATER = 6;                           // 之后每批的个数
const MORE_SLOT = 7;                       // 「更多」位于左上
const BACK_SLOT = 6;                       // 「返回」位于正左

type Hand = 'left' | 'right';
// 按键牌上的四个字母键，自上而下：扳机、正面上方的键、正面下方的键、握把
const PLATE_KEYS: readonly PadKey[] = ['trigger', 'high', 'low', 'grip'];
// 各键对应的字母组、九宫格的键位、数字页的数字
const LETTERS: Readonly<Record<Hand, readonly (readonly [text: string, code: KeyCode, digit: string])[]>> = {
  left: [['GHI', 'KeyG', '4'], ['ABC', 'KeyA', '2'], ['DEF', 'KeyD', '3'], ['JKL', 'KeyJ', '5']],
  right: [['MNO', 'KeyM', '6'], ['TUV', 'KeyT', '8'], ['WXYZ', 'KeyW', '9'], ['PQRS', 'KeyP', '7']],
};
// 面键的名称：左手 Y、X，右手 B、A；Index 手柄的双手均为 B、A
const FACE: Readonly<Record<Hand, readonly [string, string]>> = { left: ['Y', 'X'], right: ['B', 'A'] };
const faceOf = (hand: Hand, controller: ControllerKind | null): readonly [string, string] => (controller === 'index' ? FACE.right : FACE[hand]);

// 一只手的四个字母键，自上而下：键的名称(trigger、grip 为扳机、握把，其余为面键上的字母)、对应的字母组、数字页的数字
export function keyRows(hand: Hand, controller: ControllerKind | null): { key: PadKey; label: string; text: string; digit: string }[] {
  return LETTERS[hand].map(([text, , digit], i) => {
    const key = PLATE_KEYS[i] ?? 'trigger';
    const label = key === 'high' ? faceOf(hand, controller)[0] : key === 'low' ? faceOf(hand, controller)[1] : key;
    return { key, label, text, digit };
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
  ready: boolean;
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
  const slots: WheelSlot[] = Array.from({ length: SLOTS }, (_, i) => items[i] ?? {});
  if (flow.batch > 0) slots[BACK_SLOT] = { word: 'back' };
  slots[MORE_SLOT] = later ? { word: 'more' } : {};
  return slots;
}

const isEmpty = (s: WheelSlot | undefined): boolean => !s || (s.text === undefined && s.word === undefined);

// 处理手柄输入的一个事件
export function padInput(flow: Flow, kb: KbView, e: PadInput): Step {
  if (e.kind === 'tilt') {
    const wheel = wheelOf(flow, kb);
    if (e.slot !== null) return { flow: { ...flow, hit: isEmpty(wheel[e.slot]) ? null : e.slot }, acts: [] };
    if (flow.hit === null) return { flow, acts: [] };
    return pick({ ...flow, hit: null }, kb, flow.hit, wheel);
  }
  const name = `${e.hand} ${e.key}`;
  const down = e.down ? [...flow.down.filter(k => k !== name), name] : flow.down.filter(k => k !== name);
  const next: Flow = { ...flow, down };
  if (!e.down) return { flow: next, acts: [] };
  if (e.key === 'stick') return e.hand === 'right' ? { flow: { ...next, batch: 0, hit: null }, acts: [{ kind: 'key', code: 'Backspace', shift: false }] } : { flow: next, acts: [] };
  const row = LETTERS[e.hand][PLATE_KEYS.indexOf(e.key)];
  if (!row) return { flow: next, acts: [] };
  const [, code, digit] = row;
  if (flow.digits) return { flow: next, acts: [{ kind: 'text', text: digit }] };
  return { flow: { ...next, batch: 0, hit: null }, acts: [{ kind: 'key', code, shift: false }] };
}

// 确认第 slot 格
function pick(flow: Flow, kb: KbView, slot: number, wheel: readonly WheelSlot[]): Step {
  const s = wheel[slot];
  if (!s) return { flow, acts: [] };
  switch (s.word) {
    case 'more': return { flow: { ...flow, batch: flow.batch + 1 }, acts: [] };
    case 'back': return { flow: { ...flow, batch: Math.max(0, flow.batch - 1) }, acts: [] };
    case 'digits': return { flow: { ...flow, digits: true }, acts: [] };
    case 'pinyin': return { flow: { ...flow, digits: false }, acts: [] };
    case 'send': return { flow, acts: [{ kind: 'send' }] };
    case 'space': return { flow, acts: [{ kind: 'text', text: ' ' }] };
    default: break;
  }
  if (s.text === undefined) return { flow, acts: [] };
  if (!flow.digits && composing(kb)) {
    const item = kb.candidates[range(flow.batch)[0] + slot];
    return item ? { flow: { ...flow, batch: 0 }, acts: [{ kind: 'select', index: item.index }] } : { flow, acts: [] };
  }
  return { flow, acts: [{ kind: 'text', text: s.text }] };
}

// 左右两块按键牌；controller 为已连接手柄的种类(决定面键的名称)
export function platesOf(flow: Flow, controller: ControllerKind | null = null): [PlateRow[], PlateRow[]] {
  const plate = (hand: Hand): PlateRow[] => keyRows(hand, controller).map(({ key, label, text, digit }) => (
    { key: label, text: flow.digits ? digit : text, down: flow.down.includes(`${hand} ${key}`) }
  ));
  return [plate('left'), plate('right')];
}

// 九宫格拼音：已启用的语言中方案为 t9_pinyin 的一种；未启用时为 null
export const t9Of = (packs: readonly ImePack[]): ImePack | null => packs.find(p => p.engine === 'rime' && p.schema === T9_SCHEMA) ?? null;

// 当前的画面；controller 为已连接手柄的种类
export function sceneOf(flow: Flow, kb: KbView, hints: boolean, t9: boolean, controller: ControllerKind | null = null): Scene {
  const wheel = wheelOf(flow, kb);
  const hit = flow.hit !== null && !isEmpty(wheel[flow.hit]) ? flow.hit : null;
  const shown = hit === null ? undefined : wheel[hit];
  const preview = shown?.text !== undefined && shown.word === undefined && !flow.digits && composing(kb) ? shown.text : '';
  return {
    hints, plates: platesOf(flow, controller), wheel, hit, middle: flow.digits ? '' : kb.composition, text: kb.text, preview,
    notice: !t9 ? 'noT9' : !kb.ready ? 'notReady' : null,
  };
}
