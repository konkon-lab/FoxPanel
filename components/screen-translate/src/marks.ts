// 取景框的四个角标：每个角一块悬浮窗口，贴一张折角的图像。取景时是设置里的颜色，截图之后识别和翻译期间是强调色；两种都按设置里的不透明度画。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Handle } from '../../_shared/openvr/base.ts';
import type { SnapVr } from './api.ts';
import type { Rgb } from './color.ts';
import { cornerPoses, MARK_METERS, type Rect } from './frame.ts';
import type { Framing } from './settings.ts';

export const MARK_PIXELS = 64;    // 角标图像的边长(像素)
export const MARK_STROKE = 8;     // 折角的线宽(像素)
export const MARK_SORT = 6;       // 角标的排序：画在译文和面板上面
const RGBA_BYTES = 4;             // 一个像素的字节数

// 一个颜色：红、绿、蓝、不透明度，各 0–255
export type Rgba = readonly [number, number, number, number];
export const BUSY_COLOR: Rgb = [79, 91, 213];   // 识别和翻译期间

// 折角的图像：size × size，上边和左边各一条 stroke 宽的线，颜色是 color，其余像素全透明
export function cornerBitmap(size: number, stroke: number, color: Rgba): Bitmap {
  const rgba = new Uint8Array(size * size * RGBA_BYTES);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (x < stroke || y < stroke) rgba.set(color, (y * size + x) * RGBA_BYTES);
    }
  }
  return { width: size, height: size, rgba };
}

// 角标贴的图像：颜色 color，不透明度 opacity(0–1)
export const markBitmap = (color: Rgb, opacity: number): Bitmap => cornerBitmap(MARK_PIXELS, MARK_STROKE, [...color, Math.round(opacity * 255)]);

// 角标的样子：取景时的颜色，和两种颜色共用的不透明度
export type MarkLook = Pick<Framing, 'markColor' | 'markOpacity'>;

// 角标用到的悬浮窗口方法
export type MarkVr = Pick<SnapVr, 'overlay' | 'destroy' | 'show' | 'hide' | 'setWidth' | 'setSortOrder' | 'setPixels' | 'place'>;

export class Marks {
  private readonly vr: MarkVr;
  private readonly log: (text: string, level?: LogLevel) => void;
  private readonly corners: Handle[];
  private readonly images: Readonly<Record<'frame' | 'busy', Bitmap>>;
  private painted: 'frame' | 'busy' | null = null;   // 当前设置的图像；null 表示尚未设置
  private shown = false;

  // 建四个角标的悬浮窗口(隐藏着)：键是「prefix:corner.<0–3>」
  constructor(vr: MarkVr, prefix: string, look: MarkLook, log: (text: string, level?: LogLevel) => void) {
    this.vr = vr;
    this.log = log;
    this.images = { frame: markBitmap(look.markColor, look.markOpacity), busy: markBitmap(BUSY_COLOR, look.markOpacity) };
    this.corners = [0, 1, 2, 3].map(i => {
      const h = vr.overlay(`${prefix}:corner.${i}`, `FoxPanel capture corner ${i}`);
      vr.setWidth(h, MARK_METERS);
      vr.setSortOrder(h, MARK_SORT);
      return h;
    });
  }

  // 取景框出现：取景颜色的角标显示在矩形的四个角上
  show(rect: Rect): void {
    this.present('frame', rect);
  }

  // 取景框移至新矩形：仅更新位置
  move(rect: Rect): void {
    cornerPoses(rect).forEach((pose, i) => this.vr.place(this.corners[i] ?? 0, pose));
  }

  // 识别和翻译期间：强调色的角标显示在矩形的四个角上
  busy(rect: Rect): void {
    this.present('busy', rect);
  }

  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    for (const h of this.corners) this.vr.hide(h);
  }

  // 销毁四个悬浮窗口
  destroy(): void {
    this.shown = false;
    for (const h of this.corners) this.vr.destroy(h);
  }

  // 设置 look 对应的图像(已设置时不重复设置)，置于矩形四角并显示
  private present(look: 'frame' | 'busy', rect: Rect): void {
    if (this.painted !== look) {
      const { rgba, width, height } = this.images[look];
      const errors = this.corners.map(h => this.vr.setPixels(h, rgba, width, height)).filter(e => e !== 0);
      if (errors.length) this.log(`corner texture failed: ${errors[0]}`, 'warn');
      else this.painted = look;
    }
    this.move(rect);
    if (this.shown) return;
    this.shown = true;
    for (const h of this.corners) this.vr.show(h);
  }
}
