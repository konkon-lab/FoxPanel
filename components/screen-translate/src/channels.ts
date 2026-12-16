// 本组件各部分之间的总线频道，和收到之后的收窄

import { isObject } from '../../_shared/util.ts';

// 主进程 → 结果面板
export const STATE = 'yanuo.screen-translate/state';         // 状态(Shared)

// 结果面板 → 主进程
export const GET = 'yanuo.screen-translate/get';             // 请求当前状态
export const OP = 'yanuo.screen-translate/op';               // 结果面板上的操作：{ op: 'clear' }

// 结果面板上的操作
export interface Op {
  op: 'clear';   // 清空：隐藏译文并清除结果
}

export function readOp(v: unknown): Op | null {
  return isObject(v) && v['op'] === 'clear' ? { op: 'clear' } : null;
}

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
