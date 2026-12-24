import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeVr } from '../src/xr/fake.ts';
import { applyPoint, invert, mul, type Mat34 } from '../src/shared/xr-mat.ts';
import { levelBetween, Spaces, type SpaceMemory } from '../src/xr/spaces.ts';

const HEAD: Mat34 = [1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 1, 0];
const SHIFT: Mat34 = [0, 0, 1, 1, 0, 1, 0, 0.5, -1, 0, 0, -2];   // 原始空间到站立空间：转 90° 再平移
const SPOT: Mat34 = [1, 0, 0, 0.1, 0, 1, 0, 1.2, 0, 0, 1, -0.7];

const near = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? NaN)) < 1e-9);

test('锚定空间：没定基准时就是站立空间；定了以后放的位置和射线乘基准的逆、按原始空间交给 SteamVR', () => {
  const vr = new FakeVr();
  vr.base = SHIFT;
  const spaces = new Spaces(() => {}, { id: 0n, base: null });
  spaces.update(vr);
  assert.equal(spaces.revision, 0, '头显没有姿态时不定基准');
  assert.deepEqual(spaces.native('anchored', SPOT), { origin: 'standing', mat: SPOT });
  vr.setPose(0, HEAD);
  const poses = spaces.update(vr);
  assert.equal(spaces.revision, 1);
  assert.ok(near(poses.anchored(0).mat, HEAD), '定基准那一刻和站立空间重合');
  const placed = spaces.native('anchored', SPOT);
  assert.equal(placed.origin, 'raw');
  assert.ok(near(placed.mat, mul(invert(SHIFT), SPOT)));
  assert.deepEqual(spaces.native('raw', SPOT), { origin: 'raw', mat: SPOT });
  assert.deepEqual(spaces.native('standing', SPOT), { origin: 'standing', mat: SPOT });
  const ray = spaces.ray('anchored', [0, 1, 0], [0, 0, -1]);
  assert.equal(ray.origin, 'raw');
  assert.ok(near(ray.source, applyPoint(invert(SHIFT), [0, 1, 0])));
  assert.ok(near(ray.dir, [1, 0, 0]));
});

test('锚定空间的基准跨连接沿用(追踪空间没变)；SteamVR 退出后不再沿用；读不到 SteamVR 的变换时用头显的两个姿态算', () => {
  const kept: SpaceMemory = { id: 0n, base: null };
  const vr = new FakeVr();
  vr.setPose(0, HEAD);
  vr.universe = 3n;
  vr.base = SHIFT;
  const logs: string[] = [];
  new Spaces(t => logs.push(t), kept).update(vr);
  assert.equal(kept.id, 3n);
  assert.match(logs[0] ?? '', /from chaperone, universe 3/);
  vr.base = null;
  const again = new Spaces(t => logs.push(t), kept);
  again.update(vr);
  assert.equal(again.native('anchored', SPOT).origin, 'raw');
  assert.match(logs[1] ?? '', /from last connection/);
  again.quit();
  assert.equal(kept.base, null);
  const third = new Spaces(t => logs.push(t), kept);
  third.update(vr);
  assert.match(logs[2] ?? '', /from head pose/);
  // 两个姿态之间只留绕竖直轴的转动和平移
  const tilted: Mat34 = [1, 0, 0, 0, 0, 0.8, -0.6, 1, 0, 0.6, 0.8, 0];
  assert.ok(near(levelBetween(SHIFT, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]), SHIFT));
  assert.ok(near(levelBetween(mul(SHIFT, tilted), tilted).slice(4, 8), [0, 1, 0, 0.5]));
});

test('锚定空间：追踪空间第一次报出编号时只记下；之后换了才重新定基准', () => {
  const vr = new FakeVr();
  vr.setPose(0, HEAD);
  vr.base = SHIFT;
  const spaces = new Spaces(() => {}, { id: 0n, base: null });
  spaces.update(vr);
  assert.equal(spaces.revision, 1);
  vr.universe = 8n;
  spaces.update(vr);
  assert.equal(spaces.revision, 1);
  vr.universe = 9n;
  spaces.update(vr);
  assert.equal(spaces.revision, 2);
});

test('追踪空间换了：这次连接里第一次看到的非 0 编号只记下；换成另一个非 0 编号的那一帧才算，编号为 0 的帧不算', () => {
  const vr = new FakeVr();
  const spaces = new Spaces(() => {}, { id: 4n, base: null });
  const seen = (id: bigint): boolean => {
    vr.universe = id;
    spaces.update(vr);
    return spaces.switched;
  };
  assert.deepEqual([seen(0n), seen(4n), seen(4n), seen(0n), seen(4n), seen(5n), seen(5n), seen(0n), seen(6n)], [false, false, false, false, false, true, false, false, true]);
  // 新的连接从头记
  const next = new Spaces(() => {}, { id: 6n, base: null });
  vr.universe = 7n;
  next.update(vr);
  assert.equal(next.switched, false);
});
