// 取景框的四个角标：每个角一个悬浮层，贴一张折角的图像(经 ctx.xr 上传)。取景时是设置里的颜色，截图之后识别期间是强调色；
// 两种都按设置里的不透明度画。取景的矩形和识别的矩形分别记录：正在取景时显示取景的，否则显示识别的，均没有时隐藏。
// 角标的显示、位置和用哪张图都写进期望状态，最早下一帧生效。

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
export const BUSY_COLOR: Rgb = [79, 91, 213];   // 识别期间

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
  private framed: Rect | null = null;    // 取景框的矩形；没有取景时为 null
  private reading: Rect | null = null;   // 正在识别的矩形；没有识别时为 null

  constructor(port: MarkPort) {
    this.port = port;
  }

  // 按样子 look 上传两张图像，写一遍角标的悬浮层
  upload(look: MarkLook): void {
    this.port.image(MARK_IMAGES.frame, markBitmap(look.markColor, look.markOpacity));
    this.port.image(MARK_IMAGES.busy, markBitmap(BUSY_COLOR, look.markOpacity));
    this.publish();
  }

  // 取景框出现、移动到 rect；null 为取景结束
  frame(rect: Rect | null): void {
    this.framed = rect;
    this.publish();
  }

  // 识别 rect 里的文字；null 为识别结束
  busy(rect: Rect | null): void {
    this.reading = rect;
    this.publish();
  }

  // 四个悬浮层的期望状态：键 corner.<0–3>，按左上、右上、右下、左下
  private publish(): void {
    const rect = this.framed ?? this.reading;
    const image = !this.framed && this.reading ? MARK_IMAGES.busy : MARK_IMAGES.frame;
    const poses = rect ? cornerPoses(rect) : null;
    this.port.set([0, 1, 2, 3].map(i => {
      const mat = poses?.[i];
      return {
        key: `corner.${i}`,
        name: `FoxPanel capture corner ${i}`,
        source: { image },
        place: mat ? { space: 'standing', mat } : null,
        meters: MARK_METERS,
        sort: MARK_SORT,
        shown: rect !== null,
      };
    }));
  }
}
