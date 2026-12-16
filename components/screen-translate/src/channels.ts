// 总线消息的格式，和收到之后的收窄

import { isObject } from '../../_shared/util.ts';

// 译文页绘制完成的回执：rev 为所绘版本，width × height 为绘制时的页面宽高(CSS 像素)
export interface Drawn {
  rev: number;
  width: number;
  height: number;
}

export function readDrawn(v: unknown): Drawn | null {
  if (!isObject(v)) return null;
  const { rev, width, height } = v;
  if (typeof rev !== 'number' || typeof width !== 'number' || typeof height !== 'number') return null;
  return [rev, width, height].every(Number.isFinite) ? { rev, width, height } : null;
}
