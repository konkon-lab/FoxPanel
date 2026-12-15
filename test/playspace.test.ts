// 游玩空间组件(components/playspace)：换算、拖动、高度切换。不加载 openvr_api.dll。

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPoint, IDENTITY, mul, type Mat34, type Vec3 } from '../components/_shared/openvr/mat.ts';
import { drag, rise, type Grips } from '../components/playspace/src/gesture.ts';
import { canSave, inReach, sameOrigin, shift, turnAbout, wallsAt, type Quad } from '../components/playspace/src/space.ts';

const DEG = Math.PI / 180;

function near(actual: ArrayLike<number>, expected: ArrayLike<number>, epsilon = 1e-6): void {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs((actual[i] ?? NaN) - (expected[i] ?? NaN)) <= epsilon, `第 ${i} 项：[${Array.from(actual).join(', ')}] 和 [${Array.from(expected).join(', ')}]`);
  }
}

// 起点：站立空间的原点在原始空间里转了 90 度、挪开
const ORIGIN: Mat34 = mul(shift([1, 0.2, -2]), turnAbout(90 * DEG, [0, 0, 0]));
const WALLS: Quad[] = [
  [[-1, 0, -1], [-1, 2.5, -1], [1, 2.5, -1], [1, 0, -1]],
  [[1, 0, -1], [1, 2.5, -1], [1, 2.5, 1], [1, 0, 1]],
];

// 原始空间里的一面面墙
const rawWalls = (origin: Mat34, walls: readonly Quad[]): number[] => walls.flatMap(q => q.flatMap(c => applyPoint(origin, c)));

// ---------- 换算 ----------

test('换算：绕竖直轴转，从上往下看逆时针为正，过 pivot 的竖线上的点不动', () => {
  near(applyPoint(turnAbout(90 * DEG, [0, 0, 0]), [1, 5, 0]), [0, 5, -1]);
  near(applyPoint(turnAbout(90 * DEG, [2, 9, 3]), [2, 1, 3]), [2, 1, 3]);
  near(applyPoint(turnAbout(90 * DEG, [2, 9, 3]), [3, 1, 3]), [2, 1, 2]);
});

test('换算：墙换到新的原点下后，在原始空间里的位置不变', () => {
  const now = mul(shift([3, -1, 4]), mul(turnAbout(50 * DEG, [1, 1, 1]), ORIGIN));
  const walls = wallsAt({ origin: ORIGIN, bounds: WALLS }, now);
  near(rawWalls(now, walls), rawWalls(ORIGIN, WALLS));
  assert.notDeepEqual(walls, WALLS);
});

test('换算：同一个原点的误差范围，两个距离上限', () => {
  assert.ok(sameOrigin(ORIGIN, mul(shift([5e-7, 0, 0]), ORIGIN)));
  assert.ok(!sameOrigin(ORIGIN, mul(shift([5e-6, 0, 0]), ORIGIN)));
  assert.deepEqual([inReach(shift([0, 0, 8000])), inReach(shift([0, 0, 8000.1])), inReach(shift([6000, 0, 6000]))], [true, false, false]);
  assert.deepEqual([canSave(shift([100, 0, 0])), canSave(shift([100.1, 0, 0]))], [true, false]);
});

// ---------- 手势 ----------

const grips = (left: Vec3 | null, right: Vec3 | null): Grips => ({ left: left && { index: 1, at: left }, right: right && { index: 2, at: right } });

test('拖动：一只手按着时世界跟着手平移，上下也跟着', () => {
  near(drag(grips([0, 1, 0], null), grips([0.1, 1.2, -0.3], null)) ?? [], shift([0.1, 0.2, -0.3]));
  near(drag(grips(null, [0, 1, 0]), grips(null, [0.1, 1.2, -0.3])) ?? [], shift([0.1, 0.2, -0.3]));
});

test('拖动：按着的手变了(按下、松开、换手、换了设备)时不动', () => {
  const a: Vec3 = [0, 1, 0];
  const b: Vec3 = [0.1, 1, 0];
  for (const [from, to] of [[grips(null, null), grips(a, null)], [grips(a, null), grips(null, null)], [grips(a, null), grips(null, a)], [grips(a, null), grips(a, b)], [grips(a, b), grips(a, null)]] as const) {
    assert.equal(drag(from, to), null);
  }
  assert.equal(drag(grips(null, null), grips(null, null)), null);
  assert.equal(drag({ left: { index: 1, at: a }, right: null }, { left: { index: 4, at: b }, right: null }), null);
});

test('拖动：两只手按着时世界跟着中点平移，并按连线转过的角度绕中点转，方向和手一致', () => {
  // 两手从左右摆成从上往下看逆时针转了 40 度，中点同时挪 (0.1, 0.05, 0)；世界里贴着两手的点还贴着
  const before = grips([-0.2, 1, 0], [0.2, 1, 0]);
  const spin = mul(shift([0.1, 0.05, 0]), turnAbout(40 * DEG, [0, 1, 0]));
  const l = applyPoint(spin, [-0.2, 1, 0]);
  const r = applyPoint(spin, [0.2, 1, 0]);
  const motion = drag(before, grips(l, r));
  assert.ok(motion);
  near(motion, spin);
  assert.ok(r[2] < l[2]);   // 逆时针：右手转到远处(-Z)
  // 跨越 180 度分界时取较近的一侧
  const at = (deg: number): Grips => grips(applyPoint(turnAbout(deg * DEG, [0, 0, 0]), [-0.2, 1, 0]), applyPoint(turnAbout(deg * DEG, [0, 0, 0]), [0.2, 1, 0]));
  near(drag(at(175), at(185)) ?? [], turnAbout(10 * DEG, [0, 0, 0]));
});

test('拖动：两手一高一低也只绕竖直轴转；在水平面上几乎重合时只平移', () => {
  const tilted = drag(grips([-0.2, 1, 0], [0.2, 1, 0]), grips([-0.2, 0.9, 0], [0.2, 1.1, 0]));
  near(tilted ?? [], IDENTITY);
  near(drag(grips([0, 1, 0], [0.01, 1.4, 0]), grips([0.1, 1, 0], [0.1, 1.4, 0.01])) ?? [], shift([0.095, 0, 0.005]));
});

test('拖动：一帧里有一只手挪了超过 0.5 米时不动', () => {
  assert.equal(drag(grips([0, 1, 0], null), grips([0.51, 1, 0], null)), null);
  assert.ok(drag(grips([0, 1, 0], null), grips([0.49, 1, 0], null)));
  assert.equal(drag(grips([0, 1, 0], null), grips([0, 1.6, 0], null)), null);
  // 中点只挪了 0.3 米，右手挪了 0.6 米
  assert.equal(drag(grips([0, 1, 0], [0.4, 1, 0]), grips([0, 1, 0], [1, 1, 0])), null);
});

test('高度切换：视角升高等于世界下降', () => {
  near(rise(0.5), shift([0, -0.5, 0]));
  near(rise(-0.3), shift([0, 0.3, 0]));
});
