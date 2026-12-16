// 双眼匹配(不依赖原生库)：在识别出的各行文字上选取若干窗口，为每个窗口找出它在另一只眼的图像中对应的位置，得到该处的距离。
//
// 匹配时沿距离的倒数逐级试探，相邻两级的视差相差固定的像素数；每一级按该距离将窗口投影到另一只眼的图像，
// 计算两处像素的相关系数(不受两只眼亮度差异的影响)，取最高的一级。

import type { Bitmap } from '../../_shared/bitmap.ts';
import { applyDir, invert, mul, position, UNIT_EPSILON, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import { RGBA_BYTES } from '../../_shared/openvr/structs.ts';
import { NEAREST, projection, sightOf, type EyeView } from './frame.ts';
import type { EyeShot } from './grab.ts';
import type { Line, Quad } from './ocr-protocol.ts';
import { inverseAt, type Plane } from './plane.ts';

const MAX_WINDOWS = 32;               // 窗口数上限
const WINDOWS_PER_LINE = 6;           // 一行文字上的窗口数上限
const LONG = 3;                       // 窗口沿文字方向的长度为行高的倍数
const TALL = 1.2;                     // 窗口垂直于文字方向的长度为行高的倍数
const MIN_LONG = 24;                  // 窗口沿文字方向的最小长度(像素)
const MAX_LONG = 160;                 // 窗口沿文字方向的最大长度(像素)
const MIN_TALL = 10;                  // 窗口垂直于文字方向的最小长度(像素)
const GRID = 32;                      // 窗口每边最多取的采样点数
const MIN_CONTRAST = 4;               // 窗口内明暗的标准差低于此值时视为没有纹理(0–255)
const COARSE_SCORE = 0.6;             // 首次匹配时相关系数的下限
const FINE_SCORE = 0.75;              // 细化时相关系数的下限
const COARSE_MARGIN = 2;              // 首次匹配时在无穷远以外多试探的级数，使无穷远处的峰位于范围之内
const FINE_REACH = 3;                 // 细化时的试探范围：原结果前后各延伸的长度(像素)
const FINE_STEP = 0.25;               // 细化时的试探间隔(像素)
const PEAK_RATIO = 1.3;               // 次高峰与最高峰的代价(1 − 相关系数)之比的下限
const PEAK_FLOOR = 0.05;              // 比较两个峰时最高峰代价的下限：逐级试探时，两处相同的图案因与像素网格的相对位置不同，代价可相差数倍
const PEAK_APART = 3;                 // 与最高峰相距不超过此级数的不视为另一个峰

// 灰度图像：values 为逐行的亮度(3×3 平滑后)，left、top 为其左上角在眼睛图像中的位置
interface Gray {
  values: Float32Array;
  width: number;
  height: number;
  left: number;
  top: number;
}

// 一个窗口：x、y 为中心视线的正切(y 朝下为正)，step 为视差一个像素对应的距离倒数。各数组按采样点排列：
// rays 为视线在另一只眼坐标系中的方向(每点三个分量)，offsets 为正切与中心之差(每点两个分量)，values 为归一化的亮度
export interface Window {
  x: number;
  y: number;
  step: number;
  rays: Float64Array;
  offsets: Float64Array;
  values: Float64Array;
}

// 一个窗口的匹配结果：w 为中心的距离倒数，score 为相关系数(−1–1)
export interface Match {
  window: Window;
  w: number;
  score: number;
}

// 一行中按 1:2:1 加权平滑：起点 start，相邻两点相隔 stride，共 count 点；两端以自身代替缺少的一侧
function smooth(source: Float32Array, target: Float32Array, start: number, stride: number, count: number): void {
  const at = (i: number): number => source[start + Math.min(count - 1, Math.max(0, i)) * stride] ?? 0;
  for (let i = 0; i < count; i++) target[start + i * stride] = (at(i - 1) + 2 * at(i) + at(i + 1)) / 4;
}

function grayOf({ width, height, rgba }: Bitmap, left: number, top: number): Gray {
  const raw = new Float32Array(width * height);
  for (let i = 0; i < raw.length; i++) {
    const o = i * RGBA_BYTES;
    raw[i] = 0.299 * (rgba[o] ?? 0) + 0.587 * (rgba[o + 1] ?? 0) + 0.114 * (rgba[o + 2] ?? 0);
  }
  const across = new Float32Array(raw.length);
  for (let y = 0; y < height; y++) smooth(raw, across, y * width, 1, width);
  const values = new Float32Array(raw.length);
  for (let x = 0; x < width; x++) smooth(across, values, x, width, height);
  return { values, width, height, left, top };
}

// 归一化：减去平均值，再除以标准差与点数平方根之积，使两组数据的相关系数等于点积；标准差不超过 least 时为 null
function normalized(values: Float64Array, least: number): Float64Array | null {
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const squares = values.reduce((s, v) => s + (v - mean) ** 2, 0);
  if (squares <= least * least * values.length) return null;
  const k = 1 / Math.sqrt(squares);
  return values.map(v => (v - mean) * k);
}

// 窗口在眼睛图像中的范围(像素)：中心和两个方向的半长
interface Area {
  x: number;
  y: number;
  halfX: number;
  halfY: number;
}

// 一行文字上沿文字方向均匀分布的窗口；竖排文字沿上下方向分布
function areasOf(q: Quad, left: number, top: number): Area[] {
  const across = [(q[2] + q[4] - q[0] - q[6]) / 2, (q[3] + q[5] - q[1] - q[7]) / 2] as const;
  const down = [(q[6] + q[4] - q[0] - q[2]) / 2, (q[7] + q[5] - q[1] - q[3]) / 2] as const;
  const [wide, high] = [Math.hypot(...across), Math.hypot(...down)];
  const [along, size, thick] = wide >= high ? [across, wide, high] : [down, high, wide];
  if (thick <= 0) return [];
  const long = Math.min(size, Math.max(MIN_LONG, Math.min(MAX_LONG, LONG * thick)));
  const tall = Math.max(MIN_TALL, TALL * thick);
  const [ux, uy] = [along[0] / size, along[1] / size];
  const [halfX, halfY] = [(Math.abs(ux) * long + Math.abs(uy) * tall) / 2, (Math.abs(uy) * long + Math.abs(ux) * tall) / 2];
  const centreX = left + (q[0] + q[2] + q[4] + q[6]) / 4;
  const centreY = top + (q[1] + q[3] + q[5] + q[7]) / 4;
  const count = Math.min(WINDOWS_PER_LINE, Math.max(1, Math.round(size / long)));
  const gap = count > 1 ? (size - long) / (count - 1) : 0;
  return Array.from({ length: count }, (_, i) => {
    const shift = (i - (count - 1) / 2) * gap;
    return { x: centreX + ux * shift, y: centreY + uy * shift, halfX, halfY };
  });
}

// 从 items 中均匀抽取至多 limit 项
function sampled<T>(items: readonly T[], limit: number): T[] {
  if (items.length <= limit) return [...items];
  return items.filter((_, i) => Math.floor(i * limit / items.length) !== Math.floor((i - 1) * limit / items.length));
}

// 最高峰的位置(以相邻两级作抛物线插值)和相关系数；最高的一级低于 least 或位于两端(峰顶可能在范围外)时为 null
function peakOf(scores: readonly number[], least: number): { index: number; score: number } | null {
  const best = scores.reduce((top, s, i) => (s > (scores[top] ?? -1) ? i : top), 0);
  const [before, score, after] = [scores[best - 1], scores[best], scores[best + 1]];
  if (before === undefined || score === undefined || after === undefined || score < least) return null;
  const bend = before - 2 * score + after;
  return { index: bend < 0 ? best + (before - after) / (2 * bend) : best, score };
}

// 最高峰是否足够突出：其余各峰与它的代价之比均不小于 PEAK_RATIO
function distinct(scores: readonly number[], peak: { index: number; score: number }): boolean {
  const limit = 1 - PEAK_RATIO * Math.max(1 - peak.score, PEAK_FLOOR);
  return !scores.some((s, i) => (
    s > limit && Math.abs(i - peak.index) > PEAK_APART && s >= (scores[i - 1] ?? -1) && s >= (scores[i + 1] ?? -1)
  ));
}

export class Matcher {
  private readonly view: EyeView;                              // 主眼
  private readonly gray: Gray;
  private readonly other: ReturnType<typeof projection>;       // 另一只眼的正切与像素之间的换算
  private readonly otherGray: Gray;
  private readonly between: Mat34;                             // 主眼坐标系 → 另一只眼坐标系
  private readonly samples = new Float64Array(GRID * GRID);    // 投影后各采样点的亮度

  // main 为识别文字所用的图像，pair 为同一帧另一只眼的图像
  constructor(main: EyeShot, pair: EyeShot) {
    this.view = main.view;
    this.gray = grayOf(main.bitmap, main.box.left, main.box.top);
    this.other = projection(pair.view);
    this.otherGray = grayOf(pair.bitmap, pair.box.left, pair.box.top);
    this.between = mul(invert(pair.view.pose), main.view.pose);
  }

  // 各行文字上的窗口，总数不超过 MAX_WINDOWS；超出图像或没有纹理的不计
  windows(lines: readonly Line[]): Window[] {
    const areas = lines.flatMap(({ quad }) => areasOf(quad, this.gray.left, this.gray.top));
    return sampled(areas, MAX_WINDOWS).flatMap(area => this.window(area) ?? []);
  }

  // 首次匹配：窗口视为正对眼睛，从无穷远到 NEAREST 逐像素试探；匹配位置不唯一时为 null
  coarse(window: Window): Match | null {
    const { step } = window;
    const from = -COARSE_MARGIN * step;
    const scores = this.sweep(window, [0, 0, 0], from, step, Math.ceil(1 / NEAREST / step) + COARSE_MARGIN + 1);
    const peak = peakOf(scores, COARSE_SCORE);
    return peak && distinct(scores, peak) ? { window, w: from + peak.index * step, score: peak.score } : null;
  }

  // 细化：窗口按平面 plane 倾斜，在该平面的距离附近以更小的间隔试探
  fine(window: Window, plane: Plane): Match | null {
    const step = FINE_STEP * window.step;
    const reach = FINE_REACH / FINE_STEP;
    const from = inverseAt(plane, window.x, window.y) - reach * step;
    const peak = peakOf(this.sweep(window, plane, from, step, 2 * reach + 1), FINE_SCORE);
    return peak && { window, w: from + peak.index * step, score: peak.score };
  }

  // 窗口中心的距离倒数自 from 起每次增加 step 时的各相关系数，共 count 级；无法投影的记为 −1
  private sweep(window: Window, plane: Plane, from: number, step: number, count: number): number[] {
    return Array.from({ length: count }, (_, i) => this.score(window, plane, from + i * step) ?? -1);
  }

  private window({ x: cx, y: cy, halfX, halfY }: Area): Window | null {
    const { view, gray, between } = this;
    const x0 = Math.max(gray.left, Math.round(cx - halfX));
    const x1 = Math.min(gray.left + gray.width, Math.round(cx + halfX));
    const y0 = Math.max(gray.top, Math.round(cy - halfY));
    const y1 = Math.min(gray.top + gray.height, Math.round(cy + halfY));
    if (x1 - x0 < MIN_TALL || y1 - y0 < MIN_TALL) return null;
    const centre = sightOf(view, (x0 + x1) / 2, (y0 + y1) / 2);
    const rays: number[] = [];
    const offsets: number[] = [];
    const values: number[] = [];
    const [stepX, stepY] = [Math.ceil((x1 - x0) / GRID), Math.ceil((y1 - y0) / GRID)];
    for (let y = y0; y < y1; y += stepY) {
      for (let x = x0; x < x1; x += stepX) {
        const sight = sightOf(view, x + 0.5, y + 0.5);
        rays.push(...applyDir(between, sight));
        offsets.push(sight[0] - centre[0], centre[1] - sight[1]);
        values.push(gray.values[(y - gray.top) * gray.width + x - gray.left] ?? 0);
      }
    }
    const textured = normalized(Float64Array.from(values), MIN_CONTRAST);
    const step = this.stepAt(centre);
    return textured && step !== null
      ? { x: centre[0], y: -centre[1], step, rays: Float64Array.from(rays), offsets: Float64Array.from(offsets), values: textured }
      : null;
  }

  // 视线 sight 上视差变化一个像素对应的距离倒数：由 1 米处与无穷远处的像素之差得到；两处重合时为 null
  private stepAt(sight: Vec3): number | null {
    const { between, other: { kx, ky } } = this;
    const [x, y, z] = applyDir(between, sight);
    const [dx, dy, dz] = position(between);
    const shift = Math.hypot(((x + dx) / (z + dz) - x / z) * kx, ((y + dy) / (z + dz) - y / z) * ky);
    return shift > UNIT_EPSILON ? 1 / shift : null;
  }

  // 窗口中心的距离倒数为 w、按平面 plane 倾斜时与另一只眼图像的相关系数；投影超出图像时为 null
  private score({ rays, offsets, values }: Window, [a, b]: Plane, w: number): number | null {
    const { other: { kx, ky, ox, oy }, otherGray: gray, samples } = this;
    const [tx, ty, tz] = position(this.between);
    const count = values.length;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const at = w + a * (offsets[i * 2] ?? 0) + b * (offsets[i * 2 + 1] ?? 0);
      const depth = -((rays[i * 3 + 2] ?? 0) + tz * at);
      if (depth <= UNIT_EPSILON) return null;
      // 像素 i 的中心坐标为 i + 0.5
      const x = ((rays[i * 3] ?? 0) + tx * at) / depth * kx + ox - 0.5 - gray.left;
      const y = -((rays[i * 3 + 1] ?? 0) + ty * at) / depth * ky + oy - 0.5 - gray.top;
      const [column, row] = [Math.floor(x), Math.floor(y)];
      if (column < 0 || row < 0 || column + 1 >= gray.width || row + 1 >= gray.height) return null;
      const [u, v, o] = [x - column, y - row, row * gray.width + column];
      const upper = (gray.values[o] ?? 0) * (1 - u) + (gray.values[o + 1] ?? 0) * u;
      const lower = (gray.values[o + gray.width] ?? 0) * (1 - u) + (gray.values[o + gray.width + 1] ?? 0) * u;
      const value = upper * (1 - v) + lower * v;
      samples[i] = value;
      sum += value;
    }
    const mean = sum / count;
    let product = 0;
    let squares = 0;
    for (let i = 0; i < count; i++) {
      const value = (samples[i] ?? 0) - mean;
      product += value * (values[i] ?? 0);
      squares += value * value;
    }
    return squares > 0 ? product / Math.sqrt(squares) : 0;
  }
}
