// 画布页面探针的主进程部分和画布页面之间的总线频道，以及两边收到的内容的收窄。

import { isObject } from '../../../components/_shared/util.ts';

export const PAINT = 'yanuo.canvas-probe/paint';     // 主进程部分 → 画布页面：绘制一版(Paint)
export const PAINTED = 'yanuo.canvas-probe/painted'; // 画布页面 → 主进程部分：这一版已绘制(版本号)
export const LOADED = 'yanuo.canvas-probe/loaded';   // 画布页面 → 主进程部分：页面加载完成，请求当前的一版

// 一版内容：版本号和铺满页面的颜色(CSS 颜色)
export interface Paint {
  rev: number;
  color: string;
}

export function readPaint(raw: unknown): Paint | null {
  if (!isObject(raw)) return null;
  const { rev, color } = raw;
  return typeof rev === 'number' && typeof color === 'string' ? { rev, color } : null;
}
