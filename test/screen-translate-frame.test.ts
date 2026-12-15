import test from 'node:test';
import assert from 'node:assert/strict';
import { cropBox, frameRect, rectPoint, toPixel, toRect, type EyeView, type Rect } from '../components/screen-translate/src/frame.ts';
import { applyPoint, cross, dot, IDENTITY, position, sub, type Mat34, type Vec3 } from '../components/_shared/openvr/mat.ts';
import type { EyeFrustum } from '../components/_shared/openvr/eye.ts';
import { at, HEAD, LEFT, near, RIGHT } from './screen-translate-helpers.ts';

// 头显在原点朝 -Z 看时的一只眼：视锥左右不对称，图像 2000 × 1000
const VIEW: EyeView = { head: IDENTITY, pose: IDENTITY, frustum: { left: -1.2, right: 0.8, top: -1.1, bottom: 0.9 }, width: 2000, height: 1000 };
// 正对着眼睛、中心在正前方 0.5 米的矩形：宽 0.4 米、高 0.2 米
const FACING: Rect = { center: [0, 0, -0.5], right: [1, 0, 0], up: [0, 1, 0], normal: [0, 0, 1], width: 0.4, height: 0.2 };
// 绕 Y 转 θ、放在 p 的姿态
const yawed = (deg: number, p: Vec3): Mat34 => {
  const c = Math.cos(deg * Math.PI / 180);
  const s = Math.sin(deg * Math.PI / 180);
  return [c, 0, s, p[0], 0, 1, 0, p[1], -s, 0, c, p[2]];
};

function rect(head: Mat34 | null, left: Mat34 | null, right: Mat34 | null): Rect {
  const r = frameRect(head, left, right);
  assert.ok(r);
  return r;
}

// ---------- 取景矩形 ----------

test('取景矩形：两只手是一对对角，平面正对头显，上边照头显的上方', () => {
  const r = rect(HEAD, LEFT, RIGHT);
  near(r.center, [0, 1.6, -0.4]);
  near(r.normal, [0, 0, 1]);
  near(r.up, [0, 1, 0]);
  near(r.right, [1, 0, 0]);
  near([r.width, r.height], [0.3, 0.2]);
  near(rectPoint(r, 0, 1), position(LEFT));
  near(rectPoint(r, 1, 0), position(RIGHT));
});

test('取景矩形：两只手前后错开时平面过两只手、尽量朝着头显，两手连线是矩形的对角线', () => {
  const left = at(-0.2, 1.45, -0.35);
  const right = at(0.15, 1.7, -0.5);
  const r = rect(HEAD, left, right);
  const span = sub(position(right), position(left));
  assert.ok(Math.abs(dot(span, r.normal)) < 1e-9);
  assert.ok(Math.abs(r.width ** 2 + r.height ** 2 - dot(span, span)) < 1e-9);
  assert.ok(dot(sub(position(HEAD), r.center), r.normal) > 0);
  near(cross(r.right, r.up), r.normal);
  // 头正立：上边在水平方向上没有左右的分量(朝着头的方向上可以有)
  assert.ok(Math.abs(dot(r.up, cross([0, 1, 0], r.normal))) < 1e-9);
  near([dot(r.right, r.up), dot(r.up, r.normal)], [0, 0]);
});

test('取景矩形：交换左右手得到同一个矩形', () => {
  const left = at(-0.2, 1.45, -0.35);
  const right = at(0.15, 1.7, -0.5);
  const a = rect(HEAD, left, right);
  const b = rect(HEAD, right, left);
  for (const key of ['center', 'right', 'up', 'normal'] as const) near(a[key], b[key]);
  near([a.width, a.height], [b.width, b.height]);
});

test('取景矩形：缺少姿态、边长过短、距头显过近或过远、偏离正前方超过 45° 时不成立', () => {
  assert.equal(frameRect(null, LEFT, RIGHT), null);
  assert.equal(frameRect(HEAD, null, RIGHT), null);
  assert.equal(frameRect(HEAD, LEFT, null), null);
  assert.equal(frameRect(HEAD, LEFT, LEFT), null);
  // 边长 0.04 米起
  assert.equal(frameRect(HEAD, at(-0.15, 1.6, -0.4), at(0.15, 1.639, -0.4)), null);
  assert.ok(frameRect(HEAD, at(-0.15, 1.6, -0.4), at(0.15, 1.641, -0.4)));
  assert.equal(frameRect(HEAD, at(-0.019, 1.5, -0.4), at(0.019, 1.7, -0.4)), null);
  // 中心到头显 0.15–1.0 米
  assert.equal(frameRect(HEAD, at(-0.05, 1.55, -0.14), at(0.05, 1.65, -0.14)), null);
  assert.ok(frameRect(HEAD, at(-0.05, 1.55, -0.16), at(0.05, 1.65, -0.16)));
  assert.equal(frameRect(HEAD, at(-0.15, 1.5, -1.01), at(0.15, 1.7, -1.01)), null);
  assert.ok(frameRect(HEAD, at(-0.15, 1.5, -0.99), at(0.15, 1.7, -0.99)));
  // 头转开 44° 还有，46° 没有；在身后没有
  assert.ok(frameRect(yawed(44, [0, 1.6, 0]), LEFT, RIGHT));
  assert.equal(frameRect(yawed(46, [0, 1.6, 0]), LEFT, RIGHT), null);
  assert.equal(frameRect(HEAD, at(-0.15, 1.5, 0.4), at(0.15, 1.7, 0.4)), null);
});

// ---------- 图像和矩形之间的换算 ----------

test('点到像素：正前方落在视锥不对称量定出的主点上，视锥四条边上的点落在图像的四条边上', () => {
  assert.deepEqual(toPixel(VIEW, [0, 0, -2]), { x: 1200, y: 550 });
  near([toPixel(VIEW, [-1.2, 0, -1])?.x ?? NaN, toPixel(VIEW, [0.8, 0, -1])?.x ?? NaN], [0, 2000]);
  // 往上看到的是图像的第 0 行：眼睛坐标系里往上 1.1 是视锥的 top 那条边
  near([toPixel(VIEW, [0, 1.1, -1])?.y ?? NaN, toPixel(VIEW, [0, -0.9, -1])?.y ?? NaN], [0, 1000]);
  near(Object.values(toPixel(VIEW, [1.6, 2.2, -2]) ?? {}), [2000, 0]);
});

test('上下的约定：下方视场更大的视锥上，正前方落在图像偏上的地方；图像第 0 行是朝上的正切 −top', () => {
  // 朝上看得到正切 0.9、朝下看得到 1.4
  const frustum: EyeFrustum = { left: -1, right: 1, top: -0.9, bottom: 1.4 };
  const view: EyeView = { head: IDENTITY, pose: IDENTITY, frustum, width: 1000, height: 1000 };
  // 正前方：0.9 / 2.3 × 1000；第 0 行在朝上的正切 bottom 处的约定给出的是 1.4 / 2.3 × 1000
  near([toPixel(view, [0, 0, -1])?.y ?? NaN], [900 / 2.3]);
  near([toPixel(view, [0, 0.9, -1])?.y ?? NaN, toPixel(view, [0, -1.4, -1])?.y ?? NaN], [0, 1000]);
  // 往上的点在图像里更靠上
  assert.ok((toPixel(view, [0, 0.5, -1])?.y ?? NaN) < (toPixel(view, [0, -0.5, -1])?.y ?? NaN));
  // 像素换回矩形用的是同一个约定：第 0 行看到的是平面上高 0.9 的地方
  const wall: Rect = { center: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], normal: [0, 0, 1], width: 2, height: 2 };
  near(Object.values(toRect(view, wall, 500, 0) ?? {}), [0.5, 0.05]);
  near(Object.values(toRect(view, wall, 500, 900 / 2.3) ?? {}), [0.5, 0.5]);
  near(Object.values(toRect(view, wall, 500, 1000) ?? {}), [0.5, 1.2]);
});

test('点到像素：眼睛后面和贴着眼睛的点没有；眼睛的姿态算在里面', () => {
  assert.equal(toPixel(VIEW, [0, 0, 0.5]), null);
  assert.equal(toPixel(VIEW, [0, 0, -0.01]), null);
  assert.ok(toPixel(VIEW, [0, 0, -0.011]));
  const moved: EyeView = { ...VIEW, pose: yawed(90, [1, 2, 3]) };
  near(Object.values(toPixel(moved, applyPoint(moved.pose, [0, 0, -2])) ?? {}), [1200, 550]);
});

test('裁剪区域：四个角的范围多留 8 像素、夹进图像', () => {
  // 矩形四角的正切是 ±0.4005、±0.201：x 799.5–1600.5，y 449.5–650.5
  const r: Rect = { ...FACING, width: 0.4005, height: 0.201 };
  assert.deepEqual(cropBox(VIEW, r), { left: 791, top: 441, right: 1609, bottom: 659 });
  // 往右上挪：x 1399.5 起，右边和上边出了图像
  assert.deepEqual(cropBox(VIEW, { ...r, center: [0.3, 0.5, -0.5] }), { left: 1391, top: 0, right: 2000, bottom: 159 });
});

test('裁剪区域：有角在眼睛后面、夹完不到 32 像素时没有', () => {
  assert.equal(cropBox(VIEW, { ...FACING, center: [0, 0, 0.5] }), null);
  const tilted: Rect = { center: [0, 0, -0.1], right: [0, 0, -1], up: [0, 1, 0], normal: [1, 0, 0], width: 0.4, height: 0.2 };
  assert.equal(cropBox(VIEW, tilted), null);
  // 整个在图像右边外面
  assert.equal(cropBox(VIEW, { ...FACING, center: [1, 0, -0.5] }), null);
  // 只有一条 31 像素宽的边在图像里：31 + 8 像素的边不够 32 的是夹掉以后的宽
  const sliver: Rect = { ...FACING, width: 0.02, height: 0.02, center: [0.405, 0, -0.5] };
  assert.equal(cropBox(VIEW, sliver), null);
});

test('像素到矩形是点到像素的逆：矩形上的点投到图像再换回来差不到 1e-6，四个角是 (0,0)(1,0)(0,1)(1,1)', () => {
  const view: EyeView = { ...VIEW, pose: yawed(12, [0.03, 1.6, 0.01]) };
  const r = rect(at(0, 1.6, 0), at(-0.2, 1.45, -0.35), at(0.15, 1.7, -0.5));
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5], [0.13, 0.82], [0.9, 0.31]] as const) {
    const px = toPixel(view, rectPoint(r, u, v));
    assert.ok(px);
    const back = toRect(view, r, px.x, px.y);
    assert.ok(back);
    near([back.u, back.v], [u, v], 1e-6);
  }
});

test('像素到矩形：视线和平面平行、平面在眼睛后面时没有', () => {
  assert.equal(toRect(VIEW, { ...FACING, center: [0, 0, 0.5] }, 1200, 550), null);
  const edge: Rect = { center: [0.2, 0, -0.5], right: [0, 0, -1], up: [0, 1, 0], normal: [1, 0, 0], width: 0.4, height: 0.2 };
  assert.equal(toRect(VIEW, edge, 1200, 550), null);
});
