// 取景框的四个角标：每个角一个悬浮层，贴一张折角的图像(经 ctx.xr 上传)。取景时是设置里的颜色，截图之后识别和翻译期间是强调色；
// 两种都按设置里的不透明度画。角标的显示、位置和用哪张图都写进期望状态，最早下一帧生效。

import type { XrLayer } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Rgb } from './color.ts';
import { cornerPoses, MARK_METERS, type Rect } from './frame.ts';
import { RGBA_BYTES } from './palette.ts';
import type { Framing } from './settings.ts';

export const MARK_PIXELS = 64;    // 角标图像的边长(像素)
export const MARK_STROKE = 8;     // 折角的线宽(像素)
export const MARK_SORT = 6;       // 角标的排序：画在译文和面板上面
export const MARK_IMAGES = { frame: 'mark.frame', busy: 'mark.busy' } as const;   // 两张角标图像上传时的名字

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

// 角标用到的 ctx.xr 的能力：上传图像、写角标的几个悬浮层
export interface MarkPort {
  image(name: string, bitmap: Bitmap): void;
  set(layers: XrLayer[]): void;
}

export class Marks {
  private readonly port: MarkPort;
  private look: 'frame' | 'busy' = 'frame';   // 用哪张图
  private rect: Rect | null = null;           // 角标所在的矩形；还没放过时为 null
  private shown = false;

  constructor(port: MarkPort) {
    this.port = port;
  }

  // 按样子 look 上传两张图像，写一遍角标的悬浮层
  upload(look: MarkLook): void {
    this.port.image(MARK_IMAGES.frame, markBitmap(look.markColor, look.markOpacity));
    this.port.image(MARK_IMAGES.busy, markBitmap(BUSY_COLOR, look.markOpacity));
    this.publish();
  }

  // 取景框出现：取景颜色的角标显示在矩形的四个角上
  show(rect: Rect): void {
    this.present('frame', rect);
  }

  // 取景框移至新矩形：仅更新位置
  move(rect: Rect): void {
    this.rect = rect;
    this.publish();
  }

  // 识别和翻译期间：强调色的角标显示在矩形的四个角上
  busy(rect: Rect): void {
    this.present('busy', rect);
  }

  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    this.publish();
  }

  private present(look: 'frame' | 'busy', rect: Rect): void {
    this.look = look;
    this.rect = rect;
    this.shown = true;
    this.publish();
  }

  // 四个悬浮层的期望状态：键 corner.<0–3>，按左上、右上、右下、左下
  private publish(): void {
    const poses = this.rect ? cornerPoses(this.rect) : null;
    this.port.set([0, 1, 2, 3].map(i => {
      const mat = poses?.[i];
      return {
        key: `corner.${i}`,
        name: `FoxPanel capture corner ${i}`,
        source: { image: MARK_IMAGES[this.look] },
        place: mat ? { space: 'standing', mat } : null,
        meters: MARK_METERS,
        sort: MARK_SORT,
        shown: this.shown,
      };
    }));
  }
}
