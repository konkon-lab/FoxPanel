// 取景框的几何(均为纯函数)：由两只手柄确定的取景矩形、矩形与单眼图像之间的换算。
// 坐标都在站立空间里：Y 朝上，单位米；眼睛坐标系 X 朝右、Y 朝上、朝 -Z 看。眼睛图像的像素从左上角起，x 朝右、y 朝下。

import type { Box } from '../../_shared/d3d/device.ts';
import type { EyeFrustum } from '../../_shared/openvr/eye.ts';
import { add, applyDir, applyPoint, axis, cross, dot, invert, length, position, scale, sub, UNIT_EPSILON, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';

export const MIN_SIDE = 0.04;         // 取景矩形每边的最小长度(米)
export const REACH_MIN = 0.15;        // 矩形中心到头显的距离范围(米)
export const REACH_MAX = 1.0;
export const VIEW_DEG = 45;           // 矩形中心的方向和头显正前方的夹角上限(度)
export const PAD_PX = 8;              // 裁剪区域比矩形在图像里的范围多出的边(像素)
export const MIN_CROP = 32;           // 裁剪区域每边的最小长度(像素)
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
  frustum: EyeFrustum;
  width: number;
  height: number;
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

// 上下的约定(toPixel 和 toRect 共用，要在实机上核对)：视锥的 top、bottom 按朝下为正的正切算，图像第 0 行在 top 那条边上，
// 即朝上的正切 −top 处：y = (朝下的正切 − top) / (bottom − top) × 图像高度。
// top = −bottom 的视锥上分不出来的另外两种约定：第 0 行在朝上的正切 bottom 处，y = (bottom − 朝上的正切) / (bottom − top) × 图像高度，
// 和这里差一段上下平移 (top + bottom) / (bottom − top) × 图像高度；第 0 行在朝上的正切 top 处，和这里上下镜像。
// 核对方法：输出 GetProjectionRaw 的四个值；top ≠ −bottom 时，以图像偏上、偏下各一处已知文字检查译文是否平移或上下颠倒

// 站立空间中的一点对应眼睛图像中的像素位置(不取整，可位于图像外)；点位于眼睛后方或过于接近眼睛时为 null
export function toPixel(v: EyeView, p: Vec3): { x: number; y: number } | null {
  const e = applyPoint(invert(v.pose), p);
  const depth = -e[2];
  if (depth <= NEAR_METERS) return null;
  const { left, right, top, bottom } = v.frustum;
  const tx = e[0] / depth;
  // 朝下为正的正切(上下的约定见上)
  const ty = -e[1] / depth;
  return { x: (tx - left) / (right - left) * v.width, y: (ty - top) / (bottom - top) * v.height };
}

// 取景矩形在眼睛图像里占的区域(像素，整数)：四个角的范围向外多留 PAD_PX、夹进图像。
// 任一角位于眼睛后方或裁剪后某边小于 MIN_CROP 时为 null
export function cropBox(v: EyeView, r: Rect): Box | null {
  const corners = [rectPoint(r, 0, 0), rectPoint(r, 1, 0), rectPoint(r, 0, 1), rectPoint(r, 1, 1)].map(p => toPixel(v, p));
  const xs: number[] = [];
  const ys: number[] = [];
  for (const c of corners) {
    if (!c) return null;
    xs.push(c.x);
    ys.push(c.y);
  }
  const left = Math.max(0, Math.floor(Math.min(...xs) - PAD_PX));
  const top = Math.max(0, Math.floor(Math.min(...ys) - PAD_PX));
  const right = Math.min(v.width, Math.ceil(Math.max(...xs) + PAD_PX));
  const bottom = Math.min(v.height, Math.ceil(Math.max(...ys) + PAD_PX));
  return right - left >= MIN_CROP && bottom - top >= MIN_CROP ? { left, top, right, bottom } : null;
}

// 眼睛图像的像素 (x, y) 看到的是取景矩形所在平面上的哪一点：u 从左到右、v 从上到下，矩形里是 0–1；
// 视线和平面平行、平面在眼睛后面时为 null
export function toRect(v: EyeView, r: Rect, x: number, y: number): { u: number; v: number } | null {
  const { left, right, top, bottom } = v.frustum;
  const tx = left + x / v.width * (right - left);
  // 朝下为正的正切(上下的约定见 toPixel 上面)，眼睛坐标系的 Y 朝上
  const ty = top + y / v.height * (bottom - top);
  const ray = applyDir(v.pose, [tx, -ty, -1]);
  const eye = position(v.pose);
  const facing = dot(ray, r.normal);
  if (Math.abs(facing) < UNIT_EPSILON) return null;
  const far = dot(sub(r.center, eye), r.normal) / facing;
  if (far <= 0) return null;
  const offset = sub(add(eye, scale(ray, far)), r.center);
  return { u: dot(offset, r.right) / r.width + 0.5, v: 0.5 - dot(offset, r.up) / r.height };
}
