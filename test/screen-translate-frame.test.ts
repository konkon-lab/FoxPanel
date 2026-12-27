import test from 'node:test';
import assert from 'node:assert/strict';
import {
  asMat, cornerPoses, cropBox, frameRect, inView, MARK_METERS, NEAREST, PAGE_LONG, PAGE_SHORT_MIN, pairBox, quadOf, rectOn, rectPoint, RESULT_METERS, resultQuad, sheetPoint, sheetSize, toPixel, toRect,
  type EyeView, type Rect,
} from '../components/screen-translate/src/frame.ts';
import { applyPoint, axis, cross, distance, dot, IDENTITY, position, sub, type Mat34, type Vec3 } from '../components/_shared/mat.ts';
import type { XrEyeImage } from '@konkon-lab/foxpanel-sdk';
import { at, near } from './poses.ts';
import { HEAD, LEFT, RIGHT } from './screen-translate-helpers.ts';

type EyeFrustum = XrEyeImage['frustum'];

// 头显在原点朝 -Z 看时的一只眼：视锥左右不对称，图像 2000 × 1000
const VIEW: EyeView = { head: IDENTITY, pose: IDENTITY, frustum: { left: -1.2, right: 0.8, top: -0.9, bottom: 1.1 }, width: 2000, height: 1000 };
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

function quad(r: Rect, eye: Vec3): { pose: Mat34; meters: number } {
  const q = resultQuad(r, eye);
  assert.ok(q);
  return q;
}

test('跟随头显：无论取景框位于视野哪一侧，译文均位于视野正中、正对头显，与头显的距离和译文平面的一样', () => {
  const head = yawed(25, [0.4, 1.7, -0.2]);
  for (const p of [[0.1, 1.5, -1.6], [-0.9, 0.8, -1], [0.4, 1.7, -1.7]] as const) {
    const relative = inView(head, yawed(10, [...p]));
    near(relative, at(0, 0, -distance([...p], position(head))));
  }
});

// ---------- 取景矩形 ----------

test('运行时给的矩阵：12 个有限数照用，个数不对或有非有限数时抛出', () => {
  assert.deepEqual(asMat(HEAD), HEAD);
  assert.throws(() => asMat(HEAD.slice(0, 11)), /malformed matrix: 11 numbers/);
  assert.throws(() => asMat([...HEAD.slice(0, 11), NaN]), /malformed matrix/);
});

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
  // 往上看到的是图像的第 0 行：眼睛坐标系里往上 1.1 是视锥的 bottom 那条边
  near([toPixel(VIEW, [0, 1.1, -1])?.y ?? NaN, toPixel(VIEW, [0, -0.9, -1])?.y ?? NaN], [0, 1000]);
  near(Object.values(toPixel(VIEW, [1.6, 2.2, -2]) ?? {}), [2000, 0]);
});

test('上下的约定：下方视场更大的视锥上，正前方落在图像偏上的地方；图像第 0 行是朝上的正切 bottom', () => {
  // 朝上看得到正切 0.9、朝下看得到 1.4
  const frustum: EyeFrustum = { left: -1, right: 1, top: -1.4, bottom: 0.9 };
  const view: EyeView = { head: IDENTITY, pose: IDENTITY, frustum, width: 1000, height: 1000 };
  // 正前方：0.9 / 2.3 × 1000；第 0 行在朝上的正切 −top 处的约定给出的是 1.4 / 2.3 × 1000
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

test('另一只眼图像中的对应区域：包含同一视线上 0.25 米至无穷远各处的点；不在图像内时没有', () => {
  const other: EyeView = { ...VIEW, pose: at(0.063, 0, 0) };
  const box = { left: 900, top: 400, right: 1100, bottom: 500 };
  const area = pairBox(VIEW, other, box) ?? assert.fail('没有区域');
  for (const meters of [NEAREST, 1, 10, 1000]) {
    // 像素 (1000, 450) 处视线的正切为 (−0.2, −0.2)
    const p = toPixel(other, [-0.2 * meters, 0.2 * meters, -meters]) ?? assert.fail('不在图像里');
    assert.ok(p.x >= area.left && p.x <= area.right && p.y >= area.top && p.y <= area.bottom, `${meters} 米`);
  }
  assert.equal(pairBox(VIEW, { ...VIEW, pose: yawed(180, [0, 0, 0]) }, box), null);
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

// ---------- 译文平面、角标、译文页 ----------

test('译文平面：矩形中心距眼睛不小于 1.5 米时与取景矩形相同', () => {
  const far: Rect = { ...FACING, center: [0.1, 0.2, -1.5] };
  for (const r of [far, { ...far, center: [0, 0, -2.5] as Vec3 }]) {
    const q = quad(r, [0, 0, 0]);
    near(position(q.pose), r.center);
    near([...axis(q.pose, 0), ...axis(q.pose, 1), ...axis(q.pose, 2)], [...r.right, ...r.up, ...r.normal]);
    near([q.meters], [r.width]);
  }
  assert.equal(RESULT_METERS, 1.5);
});

test('译文平面：更近时以眼睛为中心等比放大，中心推到 1.5 米，眼里看到的方向不变、宽度按比例放大', () => {
  const eye: Vec3 = [0.03, 0, 0];
  const r: Rect = { ...FACING, center: [0.1, 0.05, -0.5] };
  const q = quad(r, eye);
  const k = 1.5 / distance(eye, r.center);
  near([distance(eye, position(q.pose))], [1.5]);
  near([q.meters], [0.4 * k]);
  const view: EyeView = { ...VIEW, pose: at(...eye) };
  // 推远以后的四个角在这只眼的图像里还在原来的像素上
  const pushed: Rect = { ...r, center: position(q.pose), width: q.meters, height: r.height * k };
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    near(Object.values(toPixel(view, rectPoint(pushed, u, v)) ?? {}), Object.values(toPixel(view, rectPoint(r, u, v)) ?? {}), 1e-6);
  }
  // 正对着眼睛、中心在 0.5 米处：放大 3 倍
  near([quad(FACING, [0, 0, 0]).meters], [1.2]);
});

test('译文平面：两只手前后错开、平面斜对着眼睛时中心也只推到 1.5 米', () => {
  // 平面离头显的垂直距离只有十几厘米，中心离头显半米多
  const r = rect(HEAD, at(-0.05, 1.55, -0.15), at(0.25, 1.7, -0.8));
  const eye = position(HEAD);
  assert.ok(dot(sub(eye, r.center), r.normal) < 0.2);
  const q = quad(r, eye);
  near([distance(eye, position(q.pose))], [1.5]);
  near([q.meters], [r.width * 1.5 / distance(eye, r.center)]);
  // 若按垂直距离推算，放大倍数约为十倍
  assert.ok(q.meters < r.width * 4);
});

test('文字投影到平面：矩形在平面上、朝向眼睛，容纳各行的四个角；平面在眼睛后面或与视线平行时没有', () => {
  const eye: Vec3 = [-0.03, 1.6, 0];
  const plane: Vec3 = [0.1, 0.05, -0.4];
  const row: Vec3[] = [[-0.2, 0.1, -1], [0.2, 0.1, -1], [0.2, 0.05, -1], [-0.2, 0.05, -1]];
  const on = rectOn([row], [1, 0, 0], eye, plane, 2.5) ?? assert.fail('没有结果');
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) near([dot(plane, sub(rectPoint(on, u, v), eye))], [1]);
  assert.ok(Math.abs(dot(on.right, on.up)) < 1e-9 && dot(on.normal, sub(eye, on.center)) > 0 && on.up[1] > 0.9);
  const view: EyeView = { ...VIEW, pose: at(...eye) };
  for (const [x, y, z] of row) {
    const p = toPixel(view, [eye[0] + x, eye[1] + y, eye[2] + z]) ?? assert.fail('不在图像里');
    const { u, v } = toRect(view, on, p.x, p.y) ?? assert.fail('无法投影到平面上');
    assert.ok(u > 0 && u < 1 && v > 0 && v < 1);
  }
  assert.equal(quadOf(on).meters, on.width);
  // 投影距离过远的行不计入
  const far = row.map(([x, y, z]): Vec3 => [x - 3.9, y, z]);
  near([rectOn([row, far], [1, 0, 0], eye, plane, 2.5)?.width ?? NaN], [on.width]);
  for (const other of [[0, 0, 0.4], [0, 1, 0]] as const) assert.equal(rectOn([row], [1, 0, 0], eye, [...other], 2.5), null);
});

test('译文平面：眼睛在矩形所在的平面上或平面的背面时没有', () => {
  assert.equal(resultQuad(FACING, [0, 0, -0.5]), null);
  assert.equal(resultQuad(FACING, [0.3, 0.1, -0.5]), null);
  assert.equal(resultQuad(FACING, [0, 0, -0.6]), null);
  assert.ok(resultQuad(FACING, [0, 0, -0.49]));
});

test('角标：四个都在矩形的平面上、朝着同一面，折角的顶点落在矩形的四个角上，依次顺时针转 90°', () => {
  const r = rect(HEAD, at(-0.2, 1.45, -0.35), at(0.15, 1.7, -0.5));
  const poses = cornerPoses(r);
  const corners = [rectPoint(r, 0, 0), rectPoint(r, 1, 0), rectPoint(r, 1, 1), rectPoint(r, 0, 1)];
  const half = MARK_METERS / 2;
  poses.forEach((pose, i) => {
    near(axis(pose, 2), r.normal);
    // 图像的左上角：角标自己的坐标系里 (-半边长, +半边长)
    near(applyPoint(pose, [-half, half, 0]), corners[i] ?? []);
    // 角标整个在矩形里面
    assert.ok(distance(position(pose), r.center) < distance(corners[i] ?? r.center, r.center));
  });
  near(axis(poses[0], 0), r.right);
  near(axis(poses[1], 0), r.up.map(v => -v));
  near(axis(poses[2], 0), r.right.map(v => -v));
  near(axis(poses[3], 0), r.up);
});

test('译文页：长边 1280，短边按比例、不小于 160', () => {
  assert.deepEqual([PAGE_LONG, PAGE_SHORT_MIN], [1280, 160]);
  assert.deepEqual(sheetSize({ ...FACING, width: 0.4, height: 0.2 }), { width: 1280, height: 640 });
  assert.deepEqual(sheetSize({ ...FACING, width: 0.2, height: 0.4 }), { width: 640, height: 1280 });
  assert.deepEqual(sheetSize({ ...FACING, width: 0.3, height: 0.3 }), { width: 1280, height: 1280 });
  assert.deepEqual(sheetSize({ ...FACING, width: 0.8, height: 0.05 }), { width: 1280, height: 160 });
  assert.deepEqual(sheetSize({ ...FACING, width: 0.04, height: 0.8 }), { width: 160, height: 1280 });
});

test('译文页：矩形上的位置换成页面的像素；短边被垫宽时矩形在页面正中，悬浮窗口照页面的宽度', () => {
  const plain: Rect = { ...FACING, width: 0.4, height: 0.2 };
  near(Object.values(sheetPoint(plain, 0, 0)), [0, 0]);
  near(Object.values(sheetPoint(plain, 1, 1)), [1280, 640]);
  near(Object.values(sheetPoint(plain, 0.25, 0.5)), [320, 320]);
  // 宽 0.8 米、高 0.05 米：按比例只有 80 像素高，页面垫到 160
  const flat: Rect = { ...FACING, center: [0, 0, -2], width: 0.8, height: 0.05 };
  near(Object.values(sheetPoint(flat, 0, 0)), [0, 40]);
  near(Object.values(sheetPoint(flat, 1, 1)), [1280, 120]);
  near([quad(flat, [0, 0, 0]).meters], [0.8]);
  // 宽 0.05 米、高 0.8 米：页面宽 160 像素，是 0.1 米
  const tall: Rect = { ...flat, width: 0.05, height: 0.8 };
  near(Object.values(sheetPoint(tall, 0, 0)), [40, 0]);
  near([quad(tall, [0, 0, 0]).meters], [0.1]);
});
