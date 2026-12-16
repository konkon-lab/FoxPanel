// 手柄输入的进度圆环：长按左摇杆期间显示在左手旁，按住时长对应的弧段走满一圈即进入。仅计算像素，不涉及 SteamVR。

import type { Bitmap } from '../../_shared/bitmap.ts';

export const RING_PIXELS = 96;          // 圆环图像的边长(像素)
const OUTER = 0.46;                     // 圆环外沿的半径(占边长的比例)
const INNER = 0.34;                     // 圆环内沿的半径(占边长的比例)
const TRACK: readonly number[] = [20, 24, 30, 178];    // 未完成的部分：深灰，不透明度 70%
const FILL: readonly number[] = [22, 129, 220, 255];   // 已完成的部分：蓝色 #1681dc

// progress(0–1)对应的圆环：自正上方起顺时针填充 progress 圈。像素不预乘透明度，边沿按覆盖比例淡出
export function ringImage(progress: number, size = RING_PIXELS): Bitmap {
  const rgba = new Uint8Array(size * size * 4);
  const done = Math.min(1, Math.max(0, progress));
  const centre = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - centre;
      const dy = y + 0.5 - centre;
      const r = Math.hypot(dx, dy) / size;
      // 距内外沿不足半个像素的部分按距离淡出
      const edge = Math.min(r - INNER, OUTER - r) * size + 0.5;
      const cover = Math.min(1, Math.max(0, edge));
      if (cover <= 0) continue;
      const turn = (Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1;   // 自正上方起顺时针旋转的圈数
      const color = turn < done ? FILL : TRACK;
      const at = (y * size + x) * 4;
      rgba[at] = color[0] ?? 0;
      rgba[at + 1] = color[1] ?? 0;
      rgba[at + 2] = color[2] ?? 0;
      rgba[at + 3] = Math.round((color[3] ?? 0) * cover);
    }
  }
  return { width: size, height: size, rgba };
}
