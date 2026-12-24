// 测试用的姿态：3×4 矩阵的写法和数值的比较。
import assert from 'node:assert/strict';
import type { Mat34 } from '../components/_shared/mat.ts';

// 两组数(向量、矩阵)的长度相同，各项相差不超过 eps
export function near(actual: ArrayLike<number>, expected: ArrayLike<number>, eps = 1e-9): void {
  const text = `[${Array.from(actual).join(', ')}] ≠ [${Array.from(expected).join(', ')}]`;
  assert.equal(actual.length, expected.length, text);
  for (let i = 0; i < expected.length; i++) assert.ok(Math.abs((actual[i] ?? NaN) - (expected[i] ?? NaN)) <= eps, `第 ${i} 项：${text}`);
}

// 不带旋转、放在 (x, y, z) 的姿态(朝 -Z 看)
export const at = (x: number, y: number, z: number): Mat34 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];

// 绕 Y 转 180°(朝 +Z 看)、放在 (x, y, z) 的姿态
export const turned = (x: number, y: number, z: number): Mat34 => [-1, 0, 0, x, 0, 1, 0, y, 0, 0, -1, z];

// m 平移 (dx, dy, dz)
export const shifted = (m: Mat34, dx: number, dy: number, dz: number): Mat34 =>
  [m[0], m[1], m[2], m[3] + dx, m[4], m[5], m[6], m[7] + dy, m[8], m[9], m[10], m[11] + dz];
