// 从截图里一块区域取译文的底色和字色：底色是这块区域里最多的颜色；区域里的亮度由大津法分为两类，
// 字色为与底色不在同一类的像素的平均值。取不出字色、或字色在底色上看不清时，字色按底色的亮度用黑或白。
// 指定的颜色直接采用；取自截图的字色依译文底色判断是否清晰可辨。

import type { Bitmap } from '../../_shared/bitmap.ts';
import type { XrBox as Box } from '@konkon-lab/foxpanel-sdk';
import { hexOf, type Rgb } from './color.ts';

export const RGBA_BYTES = 4; // 一个像素的字节数
const SAMPLES = 4096;        // 单块区域采样像素数上限，超出时间隔采样
const BUCKET_BITS = 4;       // 统计主色时每个通道保留的位数
const LEVELS = 256;          // 分类时亮度的级数
const CONTRAST_MIN = 4.5;    // 字色与底色的最低对比度，未达到时字色改用黑色或白色

// 指定的颜色；null = 取自截图
export type Chosen = Readonly<Record<'text' | 'background', Rgb | null>>;

export interface Colors {
  bg: string;   // 底色，'#rrggbb'
  fg: string;   // 字色，'#rrggbb'
}

// 亮度(0–1)，按通道的数值直接加权
const luma = (c: Rgb): number => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;

// 相对亮度(0–1)，通道的数值换成线性的再加权
function luminance(c: Rgb): number {
  const linear = (v: number): number => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(c[0]) + 0.7152 * linear(c[1]) + 0.0722 * linear(c[2]);
}

// 两个颜色的对比度(1–21)
export function contrast(a: Rgb, b: Rgb): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

// 亮度的级(0 – LEVELS − 1)
const levelOf = (c: Rgb): number => Math.min(LEVELS - 1, Math.round(luma(c) * (LEVELS - 1)));

// 大津法：使两类之间方差最大的分界级，级数不大于它的为暗的一类；各像素同一亮度时无法分类，为 null
export function otsu(levels: readonly number[]): number | null {
  const histogram = new Float64Array(LEVELS);
  for (const v of levels) histogram[v] = (histogram[v] ?? 0) + 1;
  const total = levels.length;
  const sum = histogram.reduce((s, n, v) => s + n * v, 0);
  let best: number | null = null;
  let most = 0;
  let darkCount = 0;
  let darkSum = 0;
  for (let t = 0; t < LEVELS - 1; t++) {
    darkCount += histogram[t] ?? 0;
    darkSum += t * (histogram[t] ?? 0);
    const lightCount = total - darkCount;
    if (!darkCount || !lightCount) continue;
    const gap = darkSum / darkCount - (sum - darkSum) / lightCount;
    const between = darkCount * lightCount * gap * gap;
    if (between > most) {
      most = between;
      best = t;
    }
  }
  return best;
}

// 几个颜色的平均
function mean(colors: readonly Rgb[]): Rgb {
  const sum = [0, 0, 0];
  for (const c of colors) c.forEach((v, i) => { sum[i] = (sum[i] ?? 0) + v; });
  return [(sum[0] ?? 0) / colors.length, (sum[1] ?? 0) / colors.length, (sum[2] ?? 0) / colors.length];
}

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

// 底色上的字色：已指定时采用指定值；取自截图的 ink 清晰可辨时采用，缺失或不可辨时采用黑白中对比度较高者
function inkOn(bg: Rgb, ink: Rgb | null, chosen: Rgb | null): Rgb {
  if (chosen) return chosen;
  if (ink && contrast(bg, ink) >= CONTRAST_MIN) return ink;
  return contrast(bg, BLACK) >= contrast(bg, WHITE) ? BLACK : WHITE;
}

// box 是 bitmap 里的一块区域(像素，右边和下边不含)，超出位图的部分不看；区域内无像素时底色按黑色处理
export function palette(bitmap: Bitmap, box: Box, chosen: Chosen): Colors {
  const left = Math.max(0, Math.floor(box.left));
  const top = Math.max(0, Math.floor(box.top));
  const right = Math.min(bitmap.width, Math.ceil(box.right));
  const bottom = Math.min(bitmap.height, Math.ceil(box.bottom));
  const step = Math.max(1, Math.ceil(Math.sqrt(Math.max(0, right - left) * Math.max(0, bottom - top) / SAMPLES)));
  const pixels: Rgb[] = [];
  for (let y = top; y < bottom; y += step) {
    for (let x = left; x < right; x += step) {
      const at = (y * bitmap.width + x) * RGBA_BYTES;
      pixels.push([bitmap.rgba[at] ?? 0, bitmap.rgba[at + 1] ?? 0, bitmap.rgba[at + 2] ?? 0]);
    }
  }
  if (!pixels.length) {
    const bg = chosen.background ?? BLACK;
    return { bg: hexOf(bg), fg: hexOf(inkOn(bg, null, chosen.text)) };
  }
  // 每个通道仅保留高位，数值相同的像素归为一组，取像素最多的一组
  const shift = 8 - BUCKET_BITS;
  const groups = new Map<number, Rgb[]>();
  for (const p of pixels) {
    const key = ((p[0] >> shift) << (2 * BUCKET_BITS)) | ((p[1] >> shift) << BUCKET_BITS) | (p[2] >> shift);
    const group = groups.get(key);
    if (group) group.push(p);
    else groups.set(key, [p]);
  }
  let most: Rgb[] = [];
  for (const group of groups.values()) if (group.length > most.length) most = group;
  const ground = mean(most);
  const levels = pixels.map(levelOf);
  const split = otsu(levels);
  const darkGround = split !== null && levelOf(ground) <= split;
  const ink = split === null ? [] : pixels.filter((_, i) => ((levels[i] ?? 0) <= split) !== darkGround);
  const bg = chosen.background ?? ground;
  return { bg: hexOf(bg), fg: hexOf(inkOn(bg, ink.length ? mean(ink) : null, chosen.text)) };
}
