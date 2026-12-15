// 取景手势的状态机(纯函数)：两只握把同时按住、取景矩形成立满 holdMs 出现取景框；取景中按下扳机截图；
// 一只握把松开或取景矩形不成立满 RELEASE_MS 取消。截图或取消之后要等握把和扳机全部松开才回到空闲。
// 可报告力度的手柄按三个阈值判定：力度达到 gripForce 视为按住；按住后低于 gripForce 减 GRIP_SLACK 才视为松开；不超过 GRIP_REST 视为完全松开。

import type { Rect } from './frame.ts';

export const HOLD_MS = 250;      // 双手按住握把且取景矩形成立持续此时长(毫秒)后显示取景框，即设置 holdMs 的默认值
export const RELEASE_MS = 120;   // 取景期间任一握把松开或取景矩形不成立持续此时长(毫秒)视为取消
export const GRIP_REST = 0.1;    // 握把力度(0–1)不超过此值视为完全松开：手放在握把上时传感器读数不会降至 0
export const GRIP_MIN = 0.15;    // 力度达到此值才视为按住；设置的 gripForce 低于此值时以此值为准
export const GRIP_SLACK = 0.1;   // 按住后力度低于阈值的幅度不超过此值时仍视为按住：握持不动时力度会上下波动

// idle 空闲；arming 握把已按住、未达时长；framing 显示取景框；draining 已截图或取消，等待按键全部松开
export type Phase = 'idle' | 'arming' | 'framing' | 'draining';

// heldMs：已经按住多久(毫秒)；lostMs：握把松开或取景矩形不成立已经多久(毫秒)；rect：最近一个成立的取景矩形
export type GestureState =
  | { phase: 'idle' }
  | { phase: 'arming'; heldMs: number }
  | { phase: 'framing'; lostMs: number; rect: Rect }
  | { phase: 'draining' };

export const REST: GestureState = { phase: 'idle' };

// 一只手的握把这一帧的读数：force 是手柄报的力度(0–1)，不报时为 null；
// key 表示取景键已按下。可报告力度的手柄上，取景键与力度来自同一按键时以力度为准，key 为假
export interface Grip {
  force: number | null;
  key: boolean;
}

// 一帧的输入：双手握把、扳机是否按下(左、右)，shoot 表示本帧有扳机由松开变为按下，rect 为本帧的取景矩形(不成立时为 null)，dtMs 为距上一帧的时长
export interface GestureInput {
  grips: readonly [Grip, Grip];
  triggers: readonly [boolean, boolean];
  shoot: boolean;
  rect: Rect | null;
  dtMs: number;
}

// 按住的判定条件：gripForce 为握把力度(0–1)，holdMs 为双手按住握把且取景矩形成立后显示取景框所需的时长(毫秒)
export interface Hold {
  gripForce: number;
  holdMs: number;
}

// show 显示取景框，move 将取景框移动到新矩形，hide 取消，capture 按该矩形截图(取景框随之隐藏)
export type GestureEvent = { kind: 'show' | 'move' | 'capture'; rect: Rect } | { kind: 'hide' };

export interface GestureStep {
  state: GestureState;
  event: GestureEvent | null;
}

// 取景框显示期间，或刚截图、取消而按键尚未全部松开时：此期间握把和扳机输入不传递给游戏
export const blocks = (s: GestureState): boolean => s.phase === 'framing' || s.phase === 'draining';

const DRAINING: GestureState = { phase: 'draining' };

// 还没完全松开
export const touched = (g: Grip): boolean => g.key || (g.force ?? 0) > GRIP_REST;

// 判定按住：held 表示此前已按住，此时允许力度略低于阈值
export function gripped(g: Grip, gripForce: number, held: boolean): boolean {
  if (g.key) return true;
  const need = Math.max(gripForce, GRIP_MIN);
  return touched(g) && (g.force ?? 0) >= (held ? need - GRIP_SLACK : need);
}

// 推进一步状态机
export function stepGesture(s: GestureState, i: GestureInput, { gripForce, holdMs }: Hold): GestureStep {
  const both = i.grips.every(g => gripped(g, gripForce, s.phase !== 'idle'));
  const pulled = i.triggers[0] || i.triggers[1];
  switch (s.phase) {
    case 'idle':
      return { state: both && i.rect && !pulled ? { phase: 'arming', heldMs: 0 } : REST, event: null };
    case 'arming': {
      if (!both || !i.rect || pulled) return { state: REST, event: null };
      const heldMs = s.heldMs + i.dtMs;
      if (heldMs < holdMs) return { state: { phase: 'arming', heldMs }, event: null };
      return { state: { phase: 'framing', lostMs: 0, rect: i.rect }, event: { kind: 'show', rect: i.rect } };
    }
    case 'framing': {
      const rect = both && i.rect ? i.rect : null;
      if (i.shoot) return { state: DRAINING, event: { kind: 'capture', rect: rect ?? s.rect } };
      if (rect) return { state: { phase: 'framing', lostMs: 0, rect }, event: { kind: 'move', rect } };
      const lostMs = s.lostMs + i.dtMs;
      if (lostMs >= RELEASE_MS) return { state: DRAINING, event: { kind: 'hide' } };
      return { state: { phase: 'framing', lostMs, rect: s.rect }, event: null };
    }
    case 'draining':
      return { state: i.grips.some(touched) || pulled ? s : REST, event: null };
  }
}
