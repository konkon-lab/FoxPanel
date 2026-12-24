// 由距离倒数拟合平面(components/screen-translate/src/plane.ts)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fitPlane, inverseAt, type Plane, type Sample } from '../components/screen-translate/src/plane.ts';
import { near } from './poses.ts';
import { random } from './screen-translate-helpers.ts';

const PRIOR = { ka: 0.2, kb: -0.1, strength: 1e-4 };
const LIMIT = 0.01;

// 平面上的 count 个点，x、y 在 ±spread 之间
function pointsOn(plane: Plane, count: number, spread: number, next: () => number): Sample[] {
  return Array.from({ length: count }, () => {
    const [x, y] = [(next() - 0.5) * 2 * spread, (next() - 0.5) * 2 * spread];
    return { x, y, w: inverseAt(plane, x, y) + (next() - 0.5) * 0.002 };
  });
}

test('离群点占七成时仍得到其余各点所在的平面', () => {
  const next = random(8);
  const strays = Array.from({ length: 28 }, () => ({ x: next() - 0.5, y: next() - 0.5, w: next() * 4 }));
  const fit = fitPlane([...pointsOn([0.3, -0.2, 0.5], 12, 0.5, next), ...strays], PRIOR, LIMIT) ?? assert.fail('没有结果');
  near(fit.plane, [0.3, -0.2, 0.5], 0.01);
  assert.ok(fit.inliers.slice(0, 12).every(Boolean) && fit.inliers.filter(Boolean).length <= 14);
});

test('远近两层：采用点数较多的一层，不得出同时经过两层的倾斜平面', () => {
  const next = random(4);
  const layer = (w: number, y: number, count: number): Sample[] => pointsOn([0, 0, w], count, 0.05, next).map(p => ({ ...p, y: p.y + y }));
  const fit = fitPlane([...layer(0.5, 0, 12), ...layer(0.8, 0.4, 4)], { ...PRIOR, ka: 0, kb: 0 }, LIMIT) ?? assert.fail('没有结果');
  assert.ok(Math.abs(inverseAt(fit.plane, 0, 0) - 0.5) < 0.005);
  assert.deepEqual(fit.inliers, [...Array.from({ length: 12 }, () => true), ...Array.from({ length: 4 }, () => false)]);
});

test('仅有一个点时倾斜取先验的值；没有点时为 null', () => {
  near(fitPlane([{ x: 0, y: 0, w: 2 }], PRIOR, LIMIT)?.plane ?? [], [0.4, -0.2, 2], 1e-6);
  assert.equal(fitPlane([], PRIOR, LIMIT), null);
});
