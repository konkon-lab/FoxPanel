// 游玩空间的换算(纯函数)。原点 = 站立空间原点在原始空间中的姿态；移动 = 在原始空间中对游戏世界施加的刚体变换，左乘在原点上。
// 长度的单位是米，角度是弧度；竖直轴是 Y，从上往下看逆时针转为正。

import { applyPoint, invert, length, mul, position, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';

export type Quad = [Vec3, Vec3, Vec3, Vec3];   // 安全边界的一面墙的四个角

// 起点：建立连接时配置中的原点及以站立空间表示的安全边界
export interface Start {
  origin: Mat34;
  bounds: readonly Quad[];
}

const SAME = 1e-6;                  // 两个原点各分量之差均小于此值时视为同一原点
const SLACK = 1e-3;                 // 判断 SteamVR 的空间配置有无变化时各分量允许的误差(米)，大于单精度浮点数在 SAVE_REACH 处的误差
const REACH = 8000;                // 原点离原始空间原点的距离上限(米)：单精度浮点数在这以内的间隔不到 1 毫米
export const SAVE_REACH = 100;      // 能写进配置的距离上限(米)

// 平移
export const shift = (v: Vec3): Mat34 => [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2]];

// 绕过 pivot 的竖直轴转 angle
export function turnAbout(angle: number, pivot: Vec3): Mat34 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const [x, , z] = pivot;
  return [c, 0, s, x - c * x - s * z, 0, 1, 0, 0, -s, 0, c, z + s * x - c * z];
}

const close = (a: readonly number[], b: readonly number[], slack: number): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? 0)) <= slack);

export const sameOrigin = (a: Mat34, b: Mat34): boolean => close(a, b, SAME);

// 原点和安全边界各分量之差均小于 SLACK：两份配置视为相同
export const sameStart = (a: Start, b: Start): boolean => close(a.origin, b.origin, SLACK) && close(a.bounds.flat(2), b.bounds.flat(2), SLACK);

// 原点离原始空间的原点有没有超出上限
export const inReach = (origin: Mat34): boolean => length(position(origin)) <= REACH;
export const canSave = (origin: Mat34): boolean => length(position(origin)) <= SAVE_REACH;

// 起点的安全边界换算到现在的原点下：墙在原始空间里的位置不变
export function wallsAt(start: Start, now: Mat34): Quad[] {
  const m = mul(invert(now), start.origin);
  return start.bounds.map(([a, b, c, d]): Quad => [applyPoint(m, a), applyPoint(m, b), applyPoint(m, c), applyPoint(m, d)]);
}
