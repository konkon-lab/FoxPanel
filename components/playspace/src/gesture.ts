// 手柄拖动和高度切换对应的游戏世界运动(纯函数)：结果为原始空间中的刚体变换，null = 不移动。
// 使用者向某一方向移动或旋转，相当于世界向相反方向移动或旋转。

import { add, distance, mul, scale, sub, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import { shift, turnAbout } from './space.ts';

const JUMP = 0.5;           // 单帧内手部位移超过此值(米)视为追踪跳变
const MIN_SPAN = 0.05;      // 两手水平距离小于此值(米)时连线方向无效

// 视角升高 height 米(负数是降低)
export const rise = (height: number): Mat34 => shift([0, -height, 0]);

// 按下拖动键且姿态有效的一只手
export interface Grip {
  index: number;    // 设备序号
  at: Vec3;         // 在原始空间里的位置
}
export interface Grips { left: Grip | null; right: Grip | null }
export const NO_GRIPS: Grips = { left: null, right: null };

// 两手连线在水平面上转过的角度；两手在水平面上几乎重合时为 0
function swing(before: [Vec3, Vec3], now: [Vec3, Vec3]): number {
  const a = sub(before[1], before[0]);
  const b = sub(now[1], now[0]);
  if (Math.hypot(a[0], a[2]) < MIN_SPAN || Math.hypot(b[0], b[2]) < MIN_SPAN) return 0;
  return Math.atan2(a[0] * -b[2] + a[2] * b[0], a[0] * b[0] + a[2] * b[2]);
}

// 单帧的拖动：世界随按下拖动键的手移动(双手时随两手中点移动并绕中点旋转)；按下拖动键的手发生变化或任一只手跳变时为 null
export function drag(before: Grips, now: Grips): Mat34 | null {
  if (before.left?.index !== now.left?.index || before.right?.index !== now.right?.index) return null;
  const from = [before.left, before.right].flatMap(g => (g ? [g.at] : []));
  const to = [now.left, now.right].flatMap(g => (g ? [g.at] : []));
  const [a0, b0] = from;
  const [a1, b1] = to;
  if (!a0 || !a1 || distance(a0, a1) > JUMP || (b0 && b1 && distance(b0, b1) > JUMP)) return null;
  const two = b0 !== undefined && b1 !== undefined;
  const pivot = two ? scale(add(a0, b0), 0.5) : a0;
  const carried = shift(sub(two ? scale(add(a1, b1), 0.5) : a1, pivot));
  return two ? mul(carried, turnAbout(swing([a0, b0], [a1, b1]), pivot)) : carried;
}
