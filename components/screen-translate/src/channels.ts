// 本组件各部分之间的总线频道，和收到之后的收窄

import { isObject } from '../../_shared/util.ts';
import type { Pack } from './ocr-models.ts';
import { isPack } from './state.ts';

// 主进程 → 结果面板、主窗口
export const STATE = 'yanuo.screen-translate/state';         // 状态(Shared)

// 结果面板、主窗口 → 主进程
export const GET = 'yanuo.screen-translate/get';             // 请求当前状态
export const OP = 'yanuo.screen-translate/op';               // 结果面板上的操作：{ op: 'clear' }
export const MODELS = 'yanuo.screen-translate/models';       // 模型文件：{ action: 'cancel' } 或 { action: 'download' | 'remove', pack }
export const PROMPT = 'yanuo.screen-translate/prompt';       // 提示词：{ text } 保存并启用该提示词；null = 恢复默认提示词

// 主进程 ↔ 译文页
export const SHEET = 'yanuo.screen-translate/sheet';         // 主进程 → 译文页：要画的内容(Sheet)
export const DRAWN = 'yanuo.screen-translate/drawn';         // 译文页 → 主进程：当前版本已绘制完成(Drawn)
export const SHEET_READY = 'yanuo.screen-translate/sheet-ready';   // 译文页 → 主进程：页面已加载完成，请求当前内容

// 结果面板上的操作
export interface Op {
  op: 'clear';   // 清空：隐藏译文并清除结果
}

export function readOp(v: unknown): Op | null {
  return isObject(v) && v['op'] === 'clear' ? { op: 'clear' } : null;
}

// 对模型文件的操作
export type ModelsOp = { action: 'cancel' } | { action: 'download' | 'remove'; pack: Pack };

export function readModels(v: unknown): ModelsOp | null {
  if (!isObject(v)) return null;
  const { action, pack } = v;
  if (action === 'cancel') return { action };
  return (action === 'download' || action === 'remove') && isPack(pack) ? { action, pack } : null;
}

// 对提示词的改动：text 为新提示词，null = 恢复默认提示词；格式不正确时为 undefined
export function readPromptPatch(v: unknown): { text: string } | null | undefined {
  if (v === null) return null;
  return isObject(v) && typeof v['text'] === 'string' ? { text: v['text'] } : undefined;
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
