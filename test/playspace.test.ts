// 游玩空间组件(components/playspace)：换算。不加载 openvr_api.dll。

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPoint, mul, type Mat34 } from '../components/_shared/openvr/mat.ts';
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
