// 识别文字前对图像做的事：裁剪、缩放、取出一行，以及把图像排成检测模型、识别模型要的输入。都是纯函数，不改传入的位图。

import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Quad } from './ocr-protocol.ts';
import type { Tensor } from './ort.ts';

export const DET_STRIDE = 32;        // 检测模型的输入宽高要是它的倍数(像素)
export const DET_MIN_SIDE = 64;      // 检测模型输入每边的最小长度(像素)，不足时放大
export const DET_MAX_SIDE = 1920;    // 检测模型输入每边的最大长度(像素)，超出时缩小
export const REC_HEIGHT = 48;        // 识别模型的输入高(像素)
export const REC_MIN_WIDTH = 320;    // 识别模型输入的最小宽度(像素)，不足时在右侧填充
export const REC_MAX_WIDTH = 3200;   // 识别模型输入的最大宽度(像素)，超长的行缩放至此宽度
export const REC_BATCH = 6;          // 识别模型每批处理的行数
export const TURN_RATIO = 1.5;       // 取出的行的高宽比不小于此值时按竖排处理，逆时针旋转 90°

const CHANNELS = 4;                                  // 位图每像素的字节数
const DET_MEAN = [0.485, 0.456, 0.406] as const;     // 检测模型各通道减的均值(通道按蓝、绿、红，像素值先除以 255)
const DET_STD = [0.229, 0.224, 0.225] as const;      // 检测模型各通道除的标准差
const BGR = [2, 1, 0] as const;                      // 模型的第 0、1、2 个通道取位图一个像素里的第几个字节

const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), max);

// 裁出矩形(像素)；矩形取整并限定在图内，限定后面积为零时返回 0 × 0 的位图
export function crop(bitmap: Bitmap, rect: { x: number; y: number; width: number; height: number }): Bitmap {
  const x0 = clamp(Math.round(rect.x), 0, bitmap.width);
  const y0 = clamp(Math.round(rect.y), 0, bitmap.height);
  const x1 = clamp(Math.round(rect.x + rect.width), x0, bitmap.width);
  const y1 = clamp(Math.round(rect.y + rect.height), y0, bitmap.height);
  if (x1 === x0 || y1 === y0) return { width: 0, height: 0, rgba: new Uint8Array(0) };
  const width = x1 - x0;
  const height = y1 - y0;
  const rgba = new Uint8Array(width * height * CHANNELS);
  for (let y = 0; y < height; y++) {
    const from = ((y0 + y) * bitmap.width + x0) * CHANNELS;
    rgba.set(bitmap.rgba.subarray(from, from + width * CHANNELS), y * width * CHANNELS);
  }
  return { width, height, rgba };
}

// 位图在 (x, y) 处(像素中心在整数坐标上)四个通道的值，双线性取样，图外的取最近的边上的像素；写进 out 的 at 处
function sample(bitmap: Bitmap, x: number, y: number, out: Uint8Array, at: number): void {
  const fx = clamp(x, 0, bitmap.width - 1);
  const fy = clamp(y, 0, bitmap.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(x0 + 1, bitmap.width - 1);
  const y1 = Math.min(y0 + 1, bitmap.height - 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const { rgba, width } = bitmap;
  const a = (y0 * width + x0) * CHANNELS;
  const b = (y0 * width + x1) * CHANNELS;
  const c = (y1 * width + x0) * CHANNELS;
  const d = (y1 * width + x1) * CHANNELS;
  for (let k = 0; k < CHANNELS; k++) {
    const top = (rgba[a + k] ?? 0) * (1 - tx) + (rgba[b + k] ?? 0) * tx;
    const bottom = (rgba[c + k] ?? 0) * (1 - tx) + (rgba[d + k] ?? 0) * tx;
    out[at + k] = Math.round(top * (1 - ty) + bottom * ty);
  }
}

// 缩放到 width × height(像素)，双线性；有一边为 0 时得到 0 × 0 的位图
export function resize(bitmap: Bitmap, width: number, height: number): Bitmap {
  if (!bitmap.width || !bitmap.height || width <= 0 || height <= 0) return { width: 0, height: 0, rgba: new Uint8Array(0) };
  if (width === bitmap.width && height === bitmap.height) return { width, height, rgba: bitmap.rgba.slice() };
  const rgba = new Uint8Array(width * height * CHANNELS);
  const sx = bitmap.width / width;
  const sy = bitmap.height / height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) sample(bitmap, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5, rgba, (y * width + x) * CHANNELS);
  }
  return { width, height, rgba };
}

// 检测模型的输入尺寸：短边不足 DET_MIN_SIDE 时等比放大到它，长边超过 DET_MAX_SIDE 时等比缩小到它；
// 得到的两边各自取最近的 DET_STRIDE 的倍数，并且不小于 DET_MIN_SIDE
export function detSize(width: number, height: number): { width: number; height: number } {
  const short = Math.min(width, height);
  const grown = short < DET_MIN_SIDE ? DET_MIN_SIDE / short : 1;
  const long = Math.max(width, height) * grown;
  const ratio = long > DET_MAX_SIDE ? grown * DET_MAX_SIDE / long : grown;
  const side = (v: number): number => Math.max(Math.round(Math.floor(v * ratio) / DET_STRIDE) * DET_STRIDE, DET_MIN_SIDE);
  return { width: side(width), height: side(height) };
}

// 检测模型的输入 [1, 3, 高, 宽]：通道按蓝、绿、红，值是 (像素值 / 255 − 均值) / 标准差
export function detTensor(bitmap: Bitmap): Tensor {
  const { width, height, rgba } = bitmap;
  const plane = width * height;
  const data = new Float32Array(3 * plane);
  for (let c = 0; c < 3; c++) {
    const byte = BGR[c] ?? 0;
    const mean = DET_MEAN[c] ?? 0;
    const std = DET_STD[c] ?? 1;
    for (let i = 0; i < plane; i++) data[c * plane + i] = ((rgba[i * CHANNELS + byte] ?? 0) / 255 - mean) / std;
  }
  return { data, dims: [1, 3, height, width] };
}

// 逆时针转 90°：原图的右边成为上边
function turned(bitmap: Bitmap): Bitmap {
  const { width, height, rgba } = bitmap;
  const out = new Uint8Array(rgba.length);
  for (let r = 0; r < width; r++) {
    for (let c = 0; c < height; c++) {
      const from = (c * width + (width - 1 - r)) * CHANNELS;
      out.set(rgba.subarray(from, from + CHANNELS), (r * height + c) * CHANNELS);
    }
  }
  return { width: height, height: width, rgba: out };
}

// 把四边形围着的一行取成矩形的位图(透视变换，双线性取样)：宽是上下两边里长的那条取整，高是左右两边里长的那条取整；
// 高不小于宽的 TURN_RATIO 倍时逆时针转 90°。宽或高不足 1 像素时为 null
export function warp(bitmap: Bitmap, quad: Quad): Bitmap | null {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = quad;
  const width = Math.floor(Math.max(Math.hypot(x1 - x0, y1 - y0), Math.hypot(x2 - x3, y2 - y3)));
  const height = Math.floor(Math.max(Math.hypot(x3 - x0, y3 - y0), Math.hypot(x2 - x1, y2 - y1)));
  if (width < 1 || height < 1 || !bitmap.width || !bitmap.height) return null;
  // 单位正方形 (u, v) 到四边形的射影变换：x = (a·u + b·v + x0) / (g·u + h·v + 1)，y 同理
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2;
  const dy1 = y1 - y2;
  const dx2 = x3 - x2;
  const dy2 = y3 - y2;
  const den = dx1 * dy2 - dx2 * dy1;
  if (den === 0) return null;
  const g = (sx * dy2 - dx2 * sy) / den;
  const h = (dx1 * sy - sx * dy1) / den;
  const a = x1 - x0 + g * x1;
  const b = x3 - x0 + h * x3;
  const d = y1 - y0 + g * y1;
  const e = y3 - y0 + h * y3;
  const rgba = new Uint8Array(width * height * CHANNELS);
  for (let y = 0; y < height; y++) {
    const v = y / height;
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const w = g * u + h * v + 1;
      sample(bitmap, (a * u + b * v + x0) / w, (d * u + e * v + y0) / w, rgba, (y * width + x) * CHANNELS);
    }
  }
  const line = { width, height, rgba };
  return height >= TURN_RATIO * width ? turned(line) : line;
}

// 一行在识别模型输入里占的宽(像素)：按高 REC_HEIGHT 等比缩放后的宽向上取整，不超过 REC_MAX_WIDTH
export function recWidth(line: Bitmap): number {
  return Math.min(Math.ceil(REC_HEIGHT * line.width / line.height), REC_MAX_WIDTH);
}

// 识别模型的一批输入 [行数, 3, REC_HEIGHT, 宽]：宽是各行所占宽里最大的，不小于 REC_MIN_WIDTH；每行缩放到高 REC_HEIGHT 靠左放，
// 右边剩下的是 0；通道按蓝、绿、红，值是 (像素值 / 255 − 0.5) / 0.5。各行的宽高都要大于 0
export function recTensor(lines: readonly Bitmap[]): Tensor {
  const widths = lines.map(recWidth);
  const width = Math.max(REC_MIN_WIDTH, ...widths);
  const plane = REC_HEIGHT * width;
  const data = new Float32Array(lines.length * 3 * plane);
  for (const [n, line] of lines.entries()) {
    const own = widths[n] ?? 0;
    const { rgba } = resize(line, own, REC_HEIGHT);
    for (let c = 0; c < 3; c++) {
      const byte = BGR[c] ?? 0;
      const base = (n * 3 + c) * plane;
      for (let y = 0; y < REC_HEIGHT; y++) {
        for (let x = 0; x < own; x++) data[base + y * width + x] = ((rgba[(y * own + x) * CHANNELS + byte] ?? 0) / 255 - 0.5) / 0.5;
      }
    }
  }
  return { data, dims: [lines.length, 3, REC_HEIGHT, width] };
}
