// 合成的双眼画面：若干平面上绘有模拟文字的图案，按两只眼的姿态和视锥逐像素求交并超采样，得到图像。
import type { Bitmap } from '../components/_shared/bitmap.ts';
import { add, applyDir, applyPoint, cross, dot, invert, mul, position, scale, sub, unit, type Mat34, type Vec3 } from '../components/_shared/openvr/mat.ts';
import { cropBox, pairBox, toPixel, type EyeView, type Rect } from '../components/screen-translate/src/frame.ts';
import type { EyeShot } from '../components/screen-translate/src/grab.ts';
import type { Line } from '../components/screen-translate/src/ocr-protocol.ts';
import { HEAD, random } from './screen-translate-helpers.ts';

// 一块平面：center 为中心，right、up 为单位向量，ink(x, y) 为该处(米)的明暗(0–1)，平面外为 null
export interface Board {
  center: Vec3;
  right: Vec3;
  up: Vec3;
  ink(x: number, y: number): number | null;
}

// 朝向 yaw(绕竖直轴)、pitch(绕水平轴)的平面，角度为度；0 时正对 +Z
export function board(center: Vec3, yaw: number, pitch: number, ink: Board['ink']): Board {
  const a = yaw * Math.PI / 180;
  const b = pitch * Math.PI / 180;
  const right: Vec3 = [Math.cos(a), 0, -Math.sin(a)];
  const normal: Vec3 = [Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)];
  return { center, right, up: cross(normal, right), ink };
}

// 模拟文字的图案：rows 行，每字占 size 米见方，每字内为 5×5 的随机格子
export function glyphs(rows: number, columns: number, size: number, seed: number, period = Infinity): Board['ink'] {
  const next = random(seed);
  const cells = Array.from({ length: rows * 2 * columns * 25 }, () => (next() < 0.45 ? 1 : 0.08));
  return (x, y) => {
    const c = x / size + columns / 2;
    const r = rows - 0.5 - y / size;
    if (c < -2 || c > columns + 2 || r < -2 || r > rows * 2 + 1) return null;
    const [ci, ri] = [Math.floor(c), Math.floor(r)];
    if (c < 0 || c >= columns || ri < 0 || ri >= rows * 2 || ri % 2) return 0.08;
    const [gx, gy] = [Math.floor((c - ci) * 6), Math.floor((r - ri) * 6)];
    if (gx === 5 || gy === 5) return 0.08;
    const column = ci % Math.min(period, columns);
    return cells[(ri * columns + column) * 25 + gy * 5 + gx] ?? 0.08;
  };
}

export interface EyesOptions {
  ipd?: number;      // 两眼间距(米)
  cant?: number;     // 两眼各自外斜的角度(度)
  size?: number;     // 图像边长(像素)
  gain?: number;     // 右眼图像亮度的倍数
  noise?: number;    // 每个像素的随机误差(0–255)
}

// 两只眼的姿态和视锥：视锥左右、上下均不对称
export function eyes({ ipd = 0.063, cant = 0, size = 1600 }: EyesOptions, head: Mat34 = HEAD): { left: EyeView; right: EyeView } {
  const eye = (side: -1 | 1): EyeView => {
    const a = -side * cant * Math.PI / 180;
    const local: Mat34 = [Math.cos(a), 0, Math.sin(a), side * ipd / 2, 0, 1, 0, 0, -Math.sin(a), 0, Math.cos(a), 0];
    const [outer, inner] = [1.2, 0.95];
    return { head, pose: mul(head, local), frustum: { left: side < 0 ? -outer : -inner, right: side < 0 ? inner : outer, top: -1, bottom: 1.15 }, width: size, height: size };
  };
  return { left: eye(-1), right: eye(1) };
}

const SUB = 3;   // 每个像素每边的采样数

// 一只眼的图像中 box 区域的像素
export function shoot(view: EyeView, box: EyeShot['box'], boards: readonly Board[], { gain = 1, noise = 0 }: EyesOptions, seed: number): EyeShot {
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  const rgba = new Uint8Array(width * height * 4);
  const next = random(seed);
  const eye = position(view.pose);
  const f = view.frustum;
  const planes = boards.map(b => ({ b, normal: cross(b.right, b.up) }));
  const look = (px: number, py: number): number => {
    const ray = applyDir(view.pose, [f.left + px / view.width * (f.right - f.left), -(f.top + py / view.height * (f.bottom - f.top)), -1]);
    let near = Infinity;
    let value = 0.3;
    for (const { b, normal } of planes) {
      const t = dot(sub(b.center, eye), normal) / dot(ray, normal);
      if (!(t > 0) || t >= near) continue;
      const p = sub(add(eye, scale(ray, t)), b.center);
      const ink = b.ink(dot(p, b.right), dot(p, b.up));
      if (ink === null) continue;
      near = t;
      value = ink;
    }
    return value;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let i = 0; i < SUB * SUB; i++) sum += look(box.left + x + (i % SUB + 0.5) / SUB, box.top + y + (Math.floor(i / SUB) + 0.5) / SUB);
      const v = Math.max(0, Math.min(255, Math.round(sum / SUB ** 2 * 220 * gain + (next() - 0.5) * 2 * noise)));
      rgba.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  const bitmap: Bitmap = { width, height, rgba };
  return { bitmap, box, view };
}

// 平面上各行文字在主眼位图中的四角
export function linesOn(b: Board, rows: number, columns: number, size: number, shot: EyeShot): Line[] {
  return Array.from({ length: rows }, (_, r) => {
    const top = (rows - 0.5 - r * 2) * size;
    const half = columns * size / 2;
    const quad = [[-half, top], [half, top], [half, top - size], [-half, top - size]].flatMap(([x = 0, y = 0]) => {
      const p = toPixel(shot.view, add(b.center, add(scale(b.right, x), scale(b.up, y))));
      return [(p?.x ?? 0) - shot.box.left, (p?.y ?? 0) - shot.box.top];
    }) as unknown as Line['quad'];
    return { quad, text: 'x'.repeat(columns), score: 1, rtl: false };
  });
}

// 正对头显、距离为 reach(米)的取景矩形，中心位于朝向 target 的视线上，halfX、halfY 为视线两侧覆盖的角度(弧度)
export function frameAt(head: Mat34, target: Vec3, halfX: number, halfY: number, reach = 0.4): Rect {
  const eye = position(head);
  const ahead = unit(sub(target, eye));
  const normal = scale(ahead, -1);
  const right = unit(cross([0, 1, 0], normal));
  return { center: add(eye, scale(ahead, reach)), right, up: cross(normal, right), normal, width: 2 * reach * Math.tan(halfX), height: 2 * reach * Math.tan(halfY) };
}

// 一次双眼截图：main 为主眼
export function capture(boards: readonly Board[], rect: Rect, options: EyesOptions = {}, main: 'left' | 'right' = 'left', head: Mat34 = HEAD): { shot: EyeShot; pair: EyeShot } {
  const both = eyes(options, head);
  const [view, mate] = main === 'left' ? [both.left, both.right] : [both.right, both.left];
  const box = cropBox(view, rect);
  const away = box && pairBox(view, mate, box);
  if (!box || !away) throw new Error('取景矩形不在图像里');
  return { shot: shoot(view, box, boards, { ...options, gain: 1 }, 11), pair: shoot(mate, away, boards, options, 29) };
}

// 点 p 在平面坐标系中的坐标(米)，第三个分量为到平面的距离
export const onBoard = (b: Board, p: Vec3): [number, number, number] => applyPoint(invert([
  b.right[0], b.up[0], cross(b.right, b.up)[0], b.center[0],
  b.right[1], b.up[1], cross(b.right, b.up)[1], b.center[1],
  b.right[2], b.up[2], cross(b.right, b.up)[2], b.center[2],
]), p);
