// 手柄输入：长按左摇杆进入，期间两只手柄的按键仅由此处处理，按下左摇杆退出。
// 每帧根据本帧的按键和上一帧保存的状态，计算新的状态和发生的事件(进入、退出、按键、右摇杆的方向)。均为纯函数。

import type { ControllerKind } from '@konkon-lab/foxpanel-sdk';
import type { Axis } from './api.ts';

const HOLD_SECONDS = 0.4;     // 进入所需的左摇杆按住时长(秒)
const TILT_ON = 0.6;          // 右摇杆偏离中心达到该值时视为推向一侧(0–1)
const TILT_OFF = 0.35;        // 已推动的右摇杆偏离中心小于该值时视为回中
const SLOTS = 8;              // 右摇杆的方向数，0 为正上方，按顺时针编号

export const SIDES = ['left', 'right'] as const;
export type Side = typeof SIDES[number];

// 一只手柄上的键：high / low 为正面上方和下方的按键，stick 为按下摇杆
export const PAD_KEYS = ['trigger', 'grip', 'high', 'low', 'stick'] as const;
export type PadKey = typeof PAD_KEYS[number];

export type PadButtons = Readonly<Record<Side, Readonly<Record<PadKey, boolean>>>>;   // 各键是否按下

export interface PadFrame {
  usable: boolean;      // 两只手柄均可用，且 SteamVR 的系统菜单未打开
  enter: boolean;       // 进入键(左摇杆)是否按下；仅在未进入时使用
  buttons: PadButtons;  // 各键；仅在进入后使用
  tilt: Axis;           // 右摇杆；仅在进入后使用
}

// 进入后一个键的状态：held 表示进入前已按下且尚未松开，松开之前不产生事件
type KeyState = 'held' | 'up' | 'down';

export type PadState =
  // held 是进入键已按住的时长(秒)；null = 需松开后再次按下才重新计时
  | { on: false; held: number | null }
  // slot 是右摇杆的方向，null = 居中；centred 为假表示摇杆在进入前已推动，回中之前不产生事件
  | { on: true; keys: Readonly<Record<Side, Readonly<Record<PadKey, KeyState>>>>; slot: number | null; centred: boolean };

export const PAD_OFF: PadState = { on: false, held: 0 };

export type PadEvent =
  | { kind: 'enter' }
  | { kind: 'leave'; why: 'stick' | 'lost' }         // stick = 按下左摇杆；lost = 手柄不可用或系统菜单已打开
  | { kind: 'key'; hand: Side; key: PadKey; down: boolean }   // 按下或松开一个键(进入前已按下的键松开时不产生事件)
  | { kind: 'tilt'; slot: number | null };           // 右摇杆推向一侧或方向变化，null = 回中

// 右摇杆的方向；was 是上一帧的方向
export function tiltSlot(was: number | null, { x, y }: Axis): number | null {
  if (Math.hypot(x, y) < (was === null ? TILT_ON : TILT_OFF)) return null;
  const turn = Math.atan2(x, y) / (2 * Math.PI);   // 自正上方起顺时针旋转的圈数
  return (Math.round(turn * SLOTS) + SLOTS) % SLOTS;
}

const perKey = (value: (key: PadKey) => KeyState): Record<PadKey, KeyState> => ({
  trigger: value('trigger'), grip: value('grip'), high: value('high'), low: value('low'), stick: value('stick'),
});

// 一帧；dt 为距上一帧的时间间隔(秒)
export function padStep(state: PadState, frame: PadFrame, dt: number): { state: PadState; events: PadEvent[] } {
  if (!state.on) {
    if (!frame.enter) return { state: PAD_OFF, events: [] };
    if (!frame.usable || state.held === null) return { state: { on: false, held: null }, events: [] };
    const held = state.held + dt;
    if (held < HOLD_SECONDS) return { state: { on: false, held }, events: [] };
    const fresh = perKey(() => 'held');
    return { state: { on: true, keys: { left: fresh, right: fresh }, slot: null, centred: false }, events: [{ kind: 'enter' }] };
  }
  if (!frame.usable) return { state: { on: false, held: null }, events: [{ kind: 'leave', why: 'lost' }] };
  const events: PadEvent[] = [];
  const next = (hand: Side): Record<PadKey, KeyState> => perKey(key => {
    const was = state.keys[hand][key];
    if (!frame.buttons[hand][key]) {
      if (was === 'down') events.push({ kind: 'key', hand, key, down: false });
      return 'up';
    }
    if (was === 'up') events.push({ kind: 'key', hand, key, down: true });
    return was === 'held' ? 'held' : 'down';
  });
  const keys = { left: next('left'), right: next('right') };
  // 左摇杆松开时退出：游戏不会收到本次按下，退出后也不会因按键仍处于按下状态而再次进入
  if (state.keys.left.stick === 'down' && keys.left.stick === 'up') return { state: PAD_OFF, events: [...events, { kind: 'leave', why: 'stick' }] };
  const centred = state.centred || Math.hypot(frame.tilt.x, frame.tilt.y) < TILT_OFF;
  const slot = centred ? tiltSlot(state.slot, frame.tilt) : null;
  if (slot !== state.slot) events.push({ kind: 'tilt', slot });
  return { state: { on: true, keys, slot, centred }, events };
}

// 手柄的种类：依据 SteamVR 提供的手柄模型名判断(如 oculus_quest2_controller_left、valve_controller_knu_1_0_left、vr_controller_vive_1_5)
export function controllerKind(model: string): ControllerKind {
  const m = model.toLowerCase();
  if (m.includes('knu') || m.includes('index')) return 'index';
  if (m.includes('vr_controller_vive') || m.includes('vive_controller')) return 'vive';
  if (m.includes('oculus') || m.includes('meta') || m.includes('quest') || m.includes('touch')) return 'touch';
  return 'other';
}

// 进入前长按的进度(0–1)；未按下、需松开后再按以及已进入时为 0
export const padProgress = (state: PadState): number => (state.on || state.held === null ? 0 : Math.min(1, state.held / HOLD_SECONDS));

// 进入、退出在日志中的写法；按键和摇杆方向可反映输入内容，不写入日志，返回 null
export function padNote(e: PadEvent): string | null {
  switch (e.kind) {
    case 'enter': return 'pad: on';
    case 'leave': return `pad: off (${e.why})`;
    default: return null;
  }
}
