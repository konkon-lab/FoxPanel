// SteamVR 的 3×4 仿射矩阵(行主序存储：前 3 列是 X/Y/Z 轴，第 4 列是位置)和三维向量的基本运算。全是纯函数。

export type Mat34 = [number, number, number, number, number, number, number, number, number, number, number, number];
export type Vec3 = [number, number, number];

export const IDENTITY: Mat34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

// 按下标取元素，越界时视为 0
export const el = (m: readonly number[], i: number): number => m[i] ?? 0;
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));

export const UNIT_EPSILON = 1e-9;   // 长度小于此值的向量视为零向量，无方向

// 单位向量；零向量时为 fallback
export function unit(v: Vec3, fallback: Vec3 = [0, 0, -1]): Vec3 {
  const n = length(v);
  return n > UNIT_EPSILON ? scale(v, 1 / n) : fallback;
}

// 矩阵乘 a·b：作用在点 p 上等于 a(b(p))
export function mul(a: Mat34, b: Mat34): Mat34 {
  const r = new Array<number>(12);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 4; j++) {
      let v = j === 3 ? el(a, i * 4 + 3) : 0;
      for (let k = 0; k < 3; k++) v += el(a, i * 4 + k) * el(b, k * 4 + j);
      r[i * 4 + j] = v;
    }
  }
  return r as Mat34;
}

// 刚体变换的逆
export function invert(m: Mat34): Mat34 {
  const p = position(m);
  const r = new Array<number>(12);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) r[i * 4 + j] = el(m, j * 4 + i);
    r[i * 4 + 3] = -(el(m, i) * p[0] + el(m, 4 + i) * p[1] + el(m, 8 + i) * p[2]);
  }
  return r as Mat34;
}

// 变换作用在点上
export function applyPoint(m: Mat34, p: readonly number[]): Vec3 {
  const d = applyDir(m, p);
  return [d[0] + m[3], d[1] + m[7], d[2] + m[11]];
}

// 变换作用在方向上：只转不移
export function applyDir(m: Mat34, d: readonly number[]): Vec3 {
  const row = (r: number): number => el(m, r * 4) * el(d, 0) + el(m, r * 4 + 1) * el(d, 1) + el(m, r * 4 + 2) * el(d, 2);
  return [row(0), row(1), row(2)];
}

const RIGID_EPSILON = 1e-3;   // 刚体变换的旋转部分：各行的长度离 1、两行的点积离 0 不超过这么多

// 是不是刚体变换：12 个有限的数，旋转部分的三行都是单位长、两两垂直、右手系(没有缩放和镜像)
export function isRigid(m: readonly number[]): m is Mat34 {
  if (m.length !== 12 || !m.every(Number.isFinite)) return false;
  const rows: Vec3[] = [0, 4, 8].map(i => [el(m, i), el(m, i + 1), el(m, i + 2)]);
  const [x, y, z] = rows;
  if (!x || !y || !z) return false;
  if (rows.some(r => Math.abs(length(r) - 1) > RIGID_EPSILON)) return false;
  if (Math.abs(dot(x, y)) > RIGID_EPSILON || Math.abs(dot(y, z)) > RIGID_EPSILON || Math.abs(dot(z, x)) > RIGID_EPSILON) return false;
  return dot(cross(x, y), z) > 0;
}

// 三个轴和位置拼成变换
export const compose = (x: Vec3, y: Vec3, z: Vec3, p: Vec3): Mat34 => [x[0], y[0], z[0], p[0], x[1], y[1], z[1], p[1], x[2], y[2], z[2], p[2]];

export const position = (m: Mat34): Vec3 => [m[3], m[7], m[11]];
export const axis = (m: Mat34, c: 0 | 1 | 2): Vec3 => [el(m, c), el(m, 4 + c), el(m, 8 + c)];
