// 截图翻译组件测试的公共部分：姿态和默认的取景矩形。

import assert from 'node:assert/strict';
import { frameRect, type EyeView, type Rect } from '../components/screen-translate/src/frame.ts';
import type { Mat34 } from '../components/_shared/openvr/mat.ts';

export const near = (a: readonly number[], b: readonly number[], eps = 1e-9): void => {
  assert.equal(a.length, b.length);
  a.forEach((v, i) => assert.ok(Math.abs(v - (b[i] ?? NaN)) < eps, `[${a.join(', ')}] ≠ [${b.join(', ')}]`));
};

// 不带旋转、放在 (x, y, z) 的姿态(朝 -Z 看)
export const at = (x: number, y: number, z: number): Mat34 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];

export const HEAD = at(0, 1.6, 0);
// 两只手举在面前 0.4 米处：左手在左下、右手在右上，定出宽 0.3 米、高 0.2 米的取景矩形
export const LEFT = at(-0.15, 1.5, -0.4);
export const RIGHT = at(0.15, 1.7, -0.4);

// 头和两只手在默认位置时的取景矩形
export function defaultRect(): Rect {
  const rect = frameRect(HEAD, LEFT, RIGHT);
  assert.ok(rect);
  return rect;
}

// 眼睛就在头显的位置、上下左右各 45° 的视锥，图像 200 × 200
export const VIEW: EyeView = { head: HEAD, pose: HEAD, frustum: { left: -1, right: 1, top: -1, bottom: 1 }, width: 200, height: 200 };
