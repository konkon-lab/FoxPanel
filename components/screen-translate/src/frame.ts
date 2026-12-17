// 取景框的几何(均为纯函数)：由两只手柄确定的取景矩形、矩形与单眼图像之间的换算、两只眼图像之间的对应范围、译文平面、四个角标的姿态、译文页的尺寸。
// 坐标都在站立空间里：Y 朝上，单位米；眼睛坐标系 X 朝右、Y 朝上、朝 -Z 看。眼睛图像的像素从左上角起，x 朝右、y 朝下。

import type { XrBox as Box, XrEyeImage, XrMat } from '@konkon-lab/foxpanel-sdk';
import { add, applyDir, applyPoint, axis, cross, distance, dot, invert, length, position, scale, sub, UNIT_EPSILON, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import { median } from './median.ts';

export const MIN_SIDE = 0.04;         // 取景矩形每边的最小长度(米)
export const REACH_MIN = 0.15;        // 矩形中心到头显的距离范围(米)
export const REACH_MAX = 1.0;
export const VIEW_DEG = 45;           // 矩形中心的方向和头显正前方的夹角上限(度)
export const RESULT_METERS = 1.5;     // 未测得文字距离时译文平面的中心到主眼的最小距离(米)
export const PAGE_LONG = 1280;        // 译文页长边(CSS 像素)
export const PAGE_SHORT_MIN = 160;    // 译文页短边的下限(CSS 像素)
export const PAD_PX = 8;              // 裁剪区域比矩形在图像里的范围多出的边(像素)
export const MIN_CROP = 32;           // 裁剪区域每边的最小长度(像素)
export const MARK_METERS = 0.03;      // 一个角标的边长(米)
const SPREAD = 3;                     // 一行文字投影到平面上后，各角与眼睛的距离不超过文字距离的此倍数
const MARGIN = 0.1;                   // 平面上的矩形比文字范围每边多出的部分：文字范围长边的此倍数，
const MARGIN_ROWS = 2;                // 且不小于行高的此倍数
export const NEAREST = 0.25;          // 计算文字距离时的最近距离(米)
const INFINITE_METERS = 1e5;          // 视为无穷远的距离(米)
const NEAR_METERS = 0.01;             // 与眼睛所在平面距离小于此值的点不投影到图像上(米)

// 取景矩形：center 是中心，right、up、normal 是单位向量(normal 朝着头显)，width、height 是边长(米)
export interface Rect {
  center: Vec3;
  right: Vec3;
  up: Vec3;
  normal: Vec3;
  width: number;
  height: number;
}

// 一只眼这一刻的图像：head 是头显在站立空间里的姿态，pose 是眼睛的姿态(头显的姿态 × 眼睛相对头显的变换)，
// frustum 是它的视锥，width × height 是图像的像素数
export interface EyeView {
  head: Mat34;
  pose: Mat34;
  frustum: XrEyeImage['frustum'];
  width: number;
  height: number;
}

// 运行时给的矩阵(行主序 12 个数)；不是 12 个有限数时抛出
export function asMat(m: XrMat): Mat34 {
  if (m.length !== 12 || !m.every(Number.isFinite)) throw new Error(`malformed matrix: ${m.length} numbers`);
  const at = (i: number): number => m[i] ?? NaN;
  return [at(0), at(1), at(2), at(3), at(4), at(5), at(6), at(7), at(8), at(9), at(10), at(11)];
}

// 长度足以确定方向时返回单位向量，否则为 null
function direction(v: Vec3): Vec3 | null {
  const n = length(v);
  return n > UNIT_EPSILON ? scale(v, 1 / n) : null;
}

// 由两只手柄确定的取景矩形：两手为矩形的一对对角，矩形平面经过两手并尽量正对头显，上边与头显上方对齐。
// 缺少姿态、边过短、与头显距离过近或过远、偏离头显正前方过大时为 null
export function frameRect(head: Mat34 | null, left: Mat34 | null, right: Mat34 | null): Rect | null {
  if (!head || !left || !right) return null;
  const span = sub(position(right), position(left));
  const along = direction(span);
  if (!along) return null;
  const center = add(position(left), scale(span, 0.5));
  const toHead = sub(position(head), center);
  const normal = direction(sub(toHead, scale(along, dot(toHead, along))));
  const headUp = axis(head, 1);
  const up = normal && direction(sub(headUp, scale(normal, dot(headUp, normal))));
  if (!normal || !up) return null;
  const across = cross(up, normal);
  const width = Math.abs(dot(span, across));
  const height = Math.abs(dot(span, up));
  if (width < MIN_SIDE || height < MIN_SIDE) return null;
  const reach = length(toHead);
  if (reach < REACH_MIN || reach > REACH_MAX) return null;
  const forward = scale(axis(head, 2), -1);
  if (dot(scale(toHead, -1 / reach), forward) < Math.cos(VIEW_DEG * Math.PI / 180)) return null;
  return { center, right: across, up, normal, width, height };
}

// 矩形上的一点：u 从左到右、v 从上到下，都是 0–1
export function rectPoint(r: Rect, u: number, v: number): Vec3 {
  return add(r.center, add(scale(r.right, (u - 0.5) * r.width), scale(r.up, (0.5 - v) * r.height)));
}

// 视线的正切与图像像素之间的换算：x = 朝右的正切 × kx + ox，y = 朝下的正切 × ky + oy。
// 上下的约定仅在此处(需在实机上核对)：视锥的 top、bottom 按朝下为正的正切算，图像第 0 行在 top 那条边上，
// 即朝上的正切 −top 处：y = (朝下的正切 − top) / (bottom − top) × 图像高度。
// top = −bottom 的视锥上分不出来的另外两种约定：第 0 行在朝上的正切 bottom 处，y = (bottom − 朝上的正切) / (bottom − top) × 图像高度，
// 和这里差一段上下平移 (top + bottom) / (bottom − top) × 图像高度；第 0 行在朝上的正切 top 处，和这里上下镜像。
// 核对方法：输出 GetProjectionRaw 的四个值；top ≠ −bottom 时，以图像偏上、偏下各一处已知文字检查译文是否平移或上下颠倒
export function projection({ frustum: { left, right, top, bottom }, width, height }: EyeView): { kx: number; ky: number; ox: number; oy: number } {
  const kx = width / (right - left);
  const ky = height / (bottom - top);
  return { kx, ky, ox: -left * kx, oy: -top * ky };
}

// 眼睛图像的像素 (x, y) 对应的视线方向(眼睛坐标系，Z 分量为 −1)
export function sightOf(v: EyeView, x: number, y: number): Vec3 {
  const { kx, ky, ox, oy } = projection(v);
  return [(x - ox) / kx, -(y - oy) / ky, -1];
}

// 站立空间中的一点对应眼睛图像中的像素位置(不取整，可位于图像外)；点位于眼睛后方或过于接近眼睛时为 null
export function toPixel(v: EyeView, p: Vec3): { x: number; y: number } | null {
  const e = applyPoint(invert(v.pose), p);
  const depth = -e[2];
  if (depth <= NEAR_METERS) return null;
  const { kx, ky, ox, oy } = projection(v);
  return { x: e[0] / depth * kx + ox, y: -e[1] / depth * ky + oy };
}

// 取景矩形在眼睛图像中所占的区域(像素，整数)，即四个角的外接区域(见 boxAround)
export function cropBox(v: EyeView, r: Rect): Box | null {
  return boxAround(v, [rectPoint(r, 0, 0), rectPoint(r, 1, 0), rectPoint(r, 0, 1), rectPoint(r, 1, 1)]);
}

// 站立空间中的各点在眼睛图像中的外接矩形，向外扩展 PAD_PX 并限制在图像范围内。任一点无法投影、裁剪后某边小于 MIN_CROP 时为 null
function boxAround(v: EyeView, points: readonly Vec3[]): Box | null {
  const pixels = points.flatMap(p => toPixel(v, p) ?? []);
  if (pixels.length < points.length) return null;
  const xs = pixels.map(p => p.x);
  const ys = pixels.map(p => p.y);
  const left = Math.max(0, Math.floor(Math.min(...xs) - PAD_PX));
  const top = Math.max(0, Math.floor(Math.min(...ys) - PAD_PX));
  const right = Math.min(v.width, Math.ceil(Math.max(...xs) + PAD_PX));
  const bottom = Math.min(v.height, Math.ceil(Math.max(...ys) + PAD_PX));
  return right - left >= MIN_CROP && bottom - top >= MIN_CROP ? { left, top, right, bottom } : null;
}

// 眼睛 v 的图像中 box 区域的内容在另一只眼 other 的图像中可能出现的范围：各角的视线上 NEAREST 处和无穷远处的点投影到 other 的图像，
// 取其外接区域(见 boxAround)
export function pairBox(v: EyeView, other: EyeView, box: Box): Box | null {
  const rays = [box.left, box.right].flatMap(x => [box.top, box.bottom].map(y => applyDir(v.pose, sightOf(v, x, y))));
  return boxAround(other, [NEAREST, INFINITE_METERS].flatMap(far => rays.map(ray => add(position(v.pose), scale(ray, far)))));
}

// 眼睛图像的像素 (x, y) 看到的是取景矩形所在平面上的哪一点：u 从左到右、v 从上到下，矩形里是 0–1；
// 视线和平面平行、平面在眼睛后面时为 null
export function toRect(v: EyeView, r: Rect, x: number, y: number): { u: number; v: number } | null {
  const ray = applyDir(v.pose, sightOf(v, x, y));
  const eye = position(v.pose);
  const facing = dot(ray, r.normal);
  if (Math.abs(facing) < UNIT_EPSILON) return null;
  const far = dot(sub(r.center, eye), r.normal) / facing;
  if (far <= 0) return null;
  const offset = sub(add(eye, scale(ray, far)), r.center);
  return { u: dot(offset, r.right) / r.width + 0.5, v: 0.5 - dot(offset, r.up) / r.height };
}

// 译文页覆盖的范围(米)：与取景矩形同中心，页面长边对应矩形长边；短边不足 PAGE_SHORT_MIN 像素时页面向外扩展
function sheetSpan(r: Rect): { width: number; height: number; pixelsPerMeter: number } {
  const pixelsPerMeter = PAGE_LONG / Math.max(r.width, r.height);
  const least = PAGE_SHORT_MIN / pixelsPerMeter;
  return { width: Math.max(r.width, least), height: Math.max(r.height, least), pixelsPerMeter };
}

// 译文页的尺寸(CSS 像素)：长边 PAGE_LONG，短边按取景矩形的比例、不小于 PAGE_SHORT_MIN
export function sheetSize(r: Rect): { width: number; height: number } {
  const span = sheetSpan(r);
  return { width: Math.round(span.width * span.pixelsPerMeter), height: Math.round(span.height * span.pixelsPerMeter) };
}

// 取景矩形上的 (u, v) 在译文页里的位置(CSS 像素，从左上角起)
export function sheetPoint(r: Rect, u: number, v: number): { x: number; y: number } {
  const span = sheetSpan(r);
  return { x: (span.width / 2 + (u - 0.5) * r.width) * span.pixelsPerMeter, y: (span.height / 2 + (v - 0.5) * r.height) * span.pixelsPerMeter };
}

// 三个轴和位置拼成姿态
const poseOf = (x: Vec3, y: Vec3, z: Vec3, p: Vec3): Mat34 => [x[0], y[0], z[0], p[0], x[1], y[1], z[1], p[1], x[2], y[2], z[2], p[2]];

// 译文悬浮窗口的位置：pose 为其在站立空间中的姿态，meters 为其宽度(米)
export interface Placement {
  pose: Mat34;
  meters: number;
}

// 悬浮窗口附着于头显时相对头显的姿态：位于视野正中、正对头显、上边朝向头显上方；
// 与头显的距离等于译文平面 pose 与取图时头显 head 的距离，使显示大小一致
export const inView = (head: Mat34, pose: Mat34): Mat34 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -distance(position(head), position(pose))];

// 未测得文字距离时的译文平面。从主眼的位置 eye 观察，与译文页位于取景矩形上时重合；
// 矩形中心与眼睛的距离小于 RESULT_METERS 时以眼睛为中心等比放大，使中心位于该距离处。
// 眼睛在矩形所在的平面上或平面的背面时为 null(从这只眼看不到矩形的正面)
export function resultQuad(r: Rect, eye: Vec3): Placement | null {
  const toCenter = sub(r.center, eye);
  if (-dot(toCenter, r.normal) <= UNIT_EPSILON) return null;
  const k = Math.max(1, RESULT_METERS / length(toCenter));
  return quadOf({ ...r, center: add(eye, scale(toCenter, k)), width: r.width * k, height: r.height * k });
}

// 译文页覆盖矩形 r 时悬浮窗口的位置
export const quadOf = (r: Rect): Placement => ({ pose: poseOf(r.right, r.up, r.normal, r.center), meters: sheetSpan(r).width });

// 平面 plane·(p − eye) = 1 上容纳各行文字的矩形，四周留有余量供译文延伸。rays 为眼睛的位置 eye 到各行四个角的视线，
// meters 为文字的距离；矩形的水平方向为 across 沿视线在平面上的投影，法线朝向眼睛。
// 有角无法投影到平面上或距离超过文字距离 SPREAD 倍的行不计入；没有可计入的行时为 null
export function rectOn(rays: readonly (readonly Vec3[])[], across: Vec3, eye: Vec3, plane: Vec3, meters: number): Rect | null {
  // 各行四个角在平面上的位置(相对眼睛)
  const rows = rays
    .filter(row => row.every(ray => dot(plane, ray) * SPREAD * meters > length(ray)))
    .map(row => row.map(ray => scale(ray, 1 / dot(plane, ray))));
  const points = rows.flat();
  if (!points.length) return null;
  const middle = scale(points.reduce((s, p) => add(s, p)), 1 / points.length);
  // 视线由 middle 向 across 偏转时，视线与平面的交点移动的方向
  const right = direction(sub(scale(across, dot(plane, middle)), scale(middle, dot(plane, across))));
  if (!right) return null;
  const normal = scale(plane, -1 / length(plane));
  const up = cross(normal, right);
  const span = (ps: readonly Vec3[], along: Vec3): [number, number] => {
    const values = ps.map(p => dot(p, along));
    return [Math.min(...values), Math.max(...values)];
  };
  const [x0, x1] = span(points, right);
  const [y0, y1] = span(points, up);
  const heights = rows.map(row => {
    const [a, b] = span(row, right);
    const [c, d] = span(row, up);
    return Math.min(b - a, d - c);
  });
  const pad = Math.max(MARGIN * Math.max(x1 - x0, y1 - y0), MARGIN_ROWS * median(heights));
  // middle 位于平面上：由它沿平面移动到范围的中心
  const toCenter = add(scale(right, (x0 + x1) / 2 - dot(middle, right)), scale(up, (y0 + y1) / 2 - dot(middle, up)));
  const center = add(eye, add(middle, toCenter));
  return { center, right, up, normal, width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad };
}

// 四个角标的姿态，按左上、右上、右下、左下：角标的图像是画在左上角的折角，依次绕法线顺时针转 0°、90°、180°、270°，
// 折角的顶点落在矩形的角上、两条边沿着矩形的边
export function cornerPoses(r: Rect): [Mat34, Mat34, Mat34, Mat34] {
  const back = (v: Vec3): Vec3 => scale(v, -1);
  const half = MARK_METERS / 2;
  // 角标的 X、Y 轴；角标中心自矩形角点向内偏移半个边长
  const corner = (u: number, v: number, x: Vec3, y: Vec3): Mat34 => (
    poseOf(x, y, r.normal, add(rectPoint(r, u, v), add(scale(x, half), scale(y, -half))))
  );
  return [corner(0, 0, r.right, r.up), corner(1, 0, back(r.up), r.right), corner(1, 1, back(r.right), back(r.up)), corner(0, 1, r.up, back(r.right))];
}
