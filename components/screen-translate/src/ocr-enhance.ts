// 识别之前对截下的位图做的处理：降噪、提高对比度、锐化，各由一项设置开关。都是纯函数，不改传入的位图，
// 出来的位图和传入的同宽高，透明度照抄；图外的像素按最近的边上的算。
// 整张图的处理可以分段做(enhancing)：大图要几百毫秒，每段完成后由调用方判断是否继续。

import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Enhance } from './settings.ts';

export const MIN_SPAN = 16;         // 亮度的范围(0–255)窄于它的图当成没有内容，对比度不动
export const SHARPEN_AMOUNT = 1;    // 锐化时像素与周围模糊值之差的放大倍数，放大后叠加回像素
export const BAND_ROWS = 256;       // 降噪、锐化每段处理的像素行数

const CHANNELS = 4;   // 位图每像素的字节数
const COLORS = 3;     // 其中颜色占前几个字节

// 分段执行的处理：每段完成后暂停，全部完成后返回位图
export type Steps = Generator<undefined, Bitmap, undefined>;

// 连续执行全部分段
function finish(steps: Steps): Bitmap {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

// 算一行像素的新值写进 out：up、mid、down 是上一行、这一行、下一行在 rgba 里的起点，width 是一行的像素数
type Row = (rgba: Uint8Array, out: Uint8ClampedArray, up: number, mid: number, down: number, width: number) => void;

// 每个像素照它的 3 × 3 邻域算出新的值，逐行处理，每 BAND_ROWS 行暂停一次
function* filtering({ width, height, rgba }: Bitmap, row: Row): Steps {
  const out = new Uint8ClampedArray(rgba);
  const stride = width * CHANNELS;
  for (let y = 0; y < height; y++) {
    const mid = y * stride;
    row(rgba, out, y > 0 ? mid - stride : mid, mid, y < height - 1 ? mid + stride : mid, width);
    if ((y + 1) % BAND_ROWS === 0 || y === height - 1) yield;
  }
  return { width, height, rgba: new Uint8Array(out.buffer) };
}

// 三个数里居中的
const middle = (a: number, b: number, c: number): number => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

// 九个数的中位数：三列各自排好后，取三个最小的里最大的、三个中间的里居中的、三个最大的里最小的，三者的中位数即为所求。
// 右移一列时复用各列已排序的结果(0、1、2 为左、中、右三列)
const medianRow: Row = (rgba, out, up, mid, down, width) => {
  for (let k = 0; k < COLORS; k++) {
    let [low0, mid0, high0] = [0, 0, 0];
    let [low1, mid1, high1] = [0, 0, 0];
    for (let x = -1; x < width; x++) {
      const at = Math.min(x + 1, width - 1) * CHANNELS + k;
      const a = rgba[up + at] ?? 0;
      const b = rgba[mid + at] ?? 0;
      const c = rgba[down + at] ?? 0;
      const low = Math.min(a, b);
      const high = Math.max(a, b);
      const low2 = Math.min(low, c);
      const mid2 = Math.max(low, Math.min(high, c));
      const high2 = Math.max(high, c);
      if (x < 0) {
        // 最左边的一列左边没有像素：左、中两列都是它
        [low1, mid1, high1] = [low2, mid2, high2];
      } else {
        out[mid + x * CHANNELS + k] = middle(
          Math.max(Math.max(low0, low1), low2),
          middle(mid0, mid1, mid2),
          Math.min(Math.min(high0, high1), high2),
        );
      }
      low0 = low1; mid0 = mid1; high0 = high1;
      low1 = low2; mid1 = mid2; high1 = high2;
    }
  }
};

// 像素加上 SHARPEN_AMOUNT 倍的它和模糊值之差；模糊值是 3 × 3 的高斯加权平均(1 2 1 / 2 4 2 / 1 2 1)，
// 等于左、中、右三列各自的加权和(1 2 1)再按 1 2 1 加起来除以 16
const sharpenRow: Row = (rgba, out, up, mid, down, width) => {
  for (let k = 0; k < COLORS; k++) {
    const column = (x: number): number => {
      const at = x * CHANNELS + k;
      return (rgba[up + at] ?? 0) + 2 * (rgba[mid + at] ?? 0) + (rgba[down + at] ?? 0);
    };
    let center = column(0);
    let left = center;
    for (let x = 0; x < width; x++) {
      const right = x < width - 1 ? column(x + 1) : center;
      const value = rgba[mid + x * CHANNELS + k] ?? 0;
      out[mid + x * CHANNELS + k] = value + SHARPEN_AMOUNT * (value - (left + 2 * center + right) / 16);
      left = center;
      center = right;
    }
  }
};

// 降噪：每个通道取 3 × 3 邻域的中位数。孤立的噪点去掉，笔画的边不模糊；只有一个像素粗的笔画也会被去掉
export const denoise = (bitmap: Bitmap): Bitmap => finish(filtering(bitmap, medianRow));

// 锐化：笔画的边两侧的明暗拉开
export const sharpen = (bitmap: Bitmap): Bitmap => finish(filtering(bitmap, sharpenRow));

// 亮度范围：相邻两像素均能达到的最暗和最亮值。孤立噪点不计入；成片区域无论面积大小均计入，
// 大图中占比很小的文字也计入范围，拉伸后其与背景的差异不会减小。不存在相邻像素时为 null
function rangeOf({ width, height, rgba }: Bitmap): { low: number; high: number } | null {
  const light = new Uint8Array(width * height);
  for (let i = 0, at = 0; i < light.length; i++, at += CHANNELS) {
    light[i] = ((rgba[at] ?? 0) * 77 + (rgba[at + 1] ?? 0) * 150 + (rgba[at + 2] ?? 0) * 29) >> 8;
  }
  let low = 256;
  let high = -1;
  const pair = (a: number, b: number): void => {
    if (a > high && b > high) high = Math.min(a, b);
    if (a < low && b < low) low = Math.max(a, b);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const here = light[at] ?? 0;
      if (x + 1 < width) pair(here, light[at + 1] ?? 0);
      if (y + 1 === height) continue;
      // 下一行中相邻的三个像素：左下、正下、右下
      if (x > 0) pair(here, light[at + width - 1] ?? 0);
      pair(here, light[at + width] ?? 0);
      if (x + 1 < width) pair(here, light[at + width + 1] ?? 0);
    }
  }
  return high < 0 ? null : { low, high };
}

// 提高对比度：亮度的范围拉开到 0–255，三个颜色通道用同一个变换
export function stretch(bitmap: Bitmap): Bitmap {
  const { width, height } = bitmap;
  const out = bitmap.rgba.slice();
  const range = rangeOf(bitmap);
  if (!range || range.high - range.low < MIN_SPAN) return { width, height, rgba: out };
  const { low, high } = range;
  const table = Uint8ClampedArray.from({ length: 256 }, (_, v) => (v - low) * 255 / (high - low));
  for (let at = 0; at < out.length; at += CHANNELS) {
    for (let k = at; k < at + COLORS; k++) out[k] = table[out[k] ?? 0] ?? 0;
  }
  return { width, height, rgba: out };
}

// 照设置处理，固定按降噪、提高对比度、锐化的次序：噪点不参与定亮度的范围，也不被锐化放大。
// 各项均未开启时不暂停，直接返回传入的位图
export function* enhancing(bitmap: Bitmap, options: Enhance): Steps {
  let out = bitmap;
  if (options.denoise) out = yield* filtering(out, medianRow);
  if (options.contrast) {
    out = stretch(out);
    yield;
  }
  if (options.sharpen) out = yield* filtering(out, sharpenRow);
  return out;
}
