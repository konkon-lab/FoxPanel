import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeVr } from '../src/xr/fake.ts';
import { applyPoint, IDENTITY, invert, isRigid, mul, type Mat34, type Vec3 } from '../src/shared/xr-mat.ts';
import { forgetSpace, levelBetween, Spaces, type SpaceMemory } from '../src/xr/spaces.ts';

const HEAD: Mat34 = [1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 1, 0];
const SHIFT: Mat34 = [0, 0, 1, 1, 0, 1, 0, 0.5, -1, 0, 0, -2];   // 原始空间到站立空间：转 90° 再平移
const SPOT: Mat34 = [1, 0, 0, 0.1, 0, 1, 0, 1.2, 0, 0, 1, -0.7];

const near = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? NaN)) < 1e-9);

const rad = (deg: number): number => deg * Math.PI / 180;
// 绕 X、Y、Z 轴转 deg 度，位置为 0
const rx = (deg: number): Mat34 => [1, 0, 0, 0, 0, Math.cos(rad(deg)), -Math.sin(rad(deg)), 0, 0, Math.sin(rad(deg)), Math.cos(rad(deg)), 0];
const ry = (deg: number): Mat34 => [Math.cos(rad(deg)), 0, Math.sin(rad(deg)), 0, 0, 1, 0, 0, -Math.sin(rad(deg)), 0, Math.cos(rad(deg)), 0];
const rz = (deg: number): Mat34 => [Math.cos(rad(deg)), -Math.sin(rad(deg)), 0, 0, Math.sin(rad(deg)), Math.cos(rad(deg)), 0, 0, 0, 0, 1, 0];
// 转动 turn、位置 p 的姿态
const poseAt = (turn: Mat34, p: Vec3): Mat34 => [turn[0], turn[1], turn[2], p[0], turn[4], turn[5], turn[6], p[1], turn[8], turn[9], turn[10], p[2]];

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

test('锚定空间的基准跨连接沿用(追踪空间没变)；清除后不沿用；读不到 SteamVR 的变换时用头显的两个姿态算', () => {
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
  forgetSpace(kept);
  assert.deepEqual(kept, { id: 0n, base: null });
  const third = new Spaces(t => logs.push(t), kept);
  third.update(vr);
  assert.match(logs[2] ?? '', /from head pose/);
});

test('两个姿态之间保持水平的变换：只有绕竖直轴的转动和平移，前一个姿态的位置正好变到后一个的位置', () => {
  // 头在原始空间里：抬头 20°、歪头 10°，在 (0.2, 1.6, 0.3)
  const from = poseAt(mul(rx(20), rz(10)), [0.2, 1.6, 0.3]);
  // 同一个头在站立空间里：SHIFT 作用在它上面
  assert.ok(near(levelBetween(poseAt(mul(ry(90), mul(rx(20), rz(10))), [1.3, 2.1, -2.2]), from), SHIFT));
  assert.ok(near(levelBetween(from, from), IDENTITY));
  // 两个姿态的俯仰和侧倾不同(读数有误差)：结果仍只绕竖直轴转动，位置仍重合
  const nod = mul(ry(90), mul(rx(23), rz(14)));
  const level = levelBetween(poseAt(nod, [1.3, 2.1, -2.2]), from);
  assert.deepEqual([level[1], level[4], level[5], level[6], level[9]], [0, 0, 1, 0, 0]);
  assert.ok(isRigid(level));
  assert.ok(near(applyPoint(level, [0.2, 1.6, 0.3]), [1.3, 2.1, -2.2]));
  // 转角：两个姿态之间的转动中绕竖直轴的分量，和 90° 相差不到 3°，又不正好是 90°
  const between = mul(nod, invert(mul(rx(20), rz(10))));
  const yaw = Math.atan2(level[2], level[0]);
  assert.ok(near([yaw], [Math.atan2(between[2] - between[8], between[0] + between[10])]));
  assert.ok(Math.abs(yaw - rad(90)) < rad(3) && Math.abs(yaw - rad(90)) > 1e-5, String(yaw));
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
