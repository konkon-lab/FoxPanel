// 译文页上的块：一段文字在页面里占的位置、对齐、底色、字色和要画的文字。由主进程部分计算后发送给译文页，译文页收窄后据此绘制。
// 主进程部分与译文页共用，本文件不依赖 Node 和页面 API。

import type { Box } from '../../_shared/d3d/device.ts';
import { isObject } from '../../_shared/util.ts';
import { sheetPoint, sheetSize, toRect, type EyeView, type Rect } from './frame.ts';
import type { Line, Quad } from './ocr-protocol.ts';
import type { Paragraph } from './paragraphs.ts';

// 一段在译文页里占的位置(CSS 像素，从左上角起)；line 是原文一行的高(CSS 像素)，译文的字号不超过它
export interface Spot {
  x: number;
  y: number;
  width: number;
  height: number;
  line: number;
}

// 一段文字靠哪边排
export type Side = 'left' | 'center' | 'right';
const SIDES: readonly Side[] = ['left', 'center', 'right'];

// 页面上的一块；text 为 null = 还没有译文，只画一个虚线框
export interface Block extends Spot {
  text: string | null;
  align: Side;
  bg: string;   // 底色，'#rrggbb'
  fg: string;   // 字色，'#rrggbb'
}

// 发给译文页的一版内容：rev 是版本(每发一版加 1)，width × height 是这一版要的页面宽高(CSS 像素)，backdrop 是各块底色的不透明度(0–1)
export interface Sheet {
  rev: number;
  width: number;
  height: number;
  backdrop: number;
  blocks: Block[];
}

// 四边形的四个角
const corners = (q: Quad): [number, number][] => [[q[0], q[1]], [q[2], q[3]], [q[4], q[5]], [q[6], q[7]]];

// 一行的高度(像素)：四边形相邻两边中较短的一边(竖排时为行宽)
function lineHeight(q: Quad): number {
  return Math.min(Math.hypot(q[2] - q[0], q[3] - q[1]), Math.hypot(q[6] - q[0], q[7] - q[1]));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] ?? 0 : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

// 一段在译文页里占的位置。paragraph 和 lines 的像素是裁剪出的位图里的，box 是这张位图在眼睛图像里的区域，
// view 是取图那一帧那只眼的姿态和视锥，rect 是取景矩形。四个角各自换到页面上再取外接矩形、夹进页面；
// 任一角无法换算(视线与矩形所在平面不相交)或裁剪后不足一个像素时为 null
export function spotOf(paragraph: Paragraph, lines: readonly Line[], box: Box, view: EyeView, rect: Rect): Spot | null {
  const page = sheetSize(rect);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of corners(paragraph.quad)) {
    const at = toRect(view, rect, box.left + x, box.top + y);
    if (!at) return null;
    const p = sheetPoint(rect, at.u, at.v);
    xs.push(p.x);
    ys.push(p.y);
  }
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const tall = paragraph.quad[5] - paragraph.quad[1];   // 这一段在位图里的高(像素)
  const perPixel = tall > 0 ? (bottom - top) / tall : 0;   // 位图中一个像素在页面上对应的高度
  const x = Math.max(0, Math.min(...xs));
  const y = Math.max(0, top);
  const width = Math.min(page.width, Math.max(...xs)) - x;
  const height = Math.min(page.height, bottom) - y;
  if (width < 1 || height < 1) return null;
  const heights = paragraph.lines.flatMap(i => { const line = lines[i]; return line ? [lineHeight(line.quad)] : []; });
  return { x, y, width, height, line: heights.length ? median(heights) * perPixel : height };
}

const SIDE_SLACK = 0.5;   // 各行左边(中线、右边)之差不超过行高的此倍数时视为对齐

// 判断原文段落的对齐方式：依次检查各行左边、中线、右边，取首个对齐的一侧(从右往左书写的文字依次检查右边、中线、左边)。
// 仅有一行、为竖排或均未对齐时无法判断，取书写起始边
export function sideOf(paragraph: Paragraph, lines: readonly Line[]): Side {
  const own = paragraph.lines.flatMap(i => { const line = lines[i]; return line ? [line] : []; });
  const rtl = own.some(l => l.rtl);
  const start = rtl ? 'right' : 'left';
  // 将同一行中的多个框合并为一个范围：框的中心位于前一框的上下边之间时视为同一行
  const rows: { top: number; bottom: number; left: number; right: number }[] = [];
  const boxes = own.map(({ quad: q }) => ({
    left: Math.min(q[0], q[6]), right: Math.max(q[2], q[4]), top: Math.min(q[1], q[3]), bottom: Math.max(q[5], q[7]),
  })).sort((a, b) => a.top + a.bottom - b.top - b.bottom);
  for (const box of boxes) {
    const row = rows.at(-1);
    const middle = (box.top + box.bottom) / 2;
    if (!row || middle > row.bottom) rows.push(box);
    else Object.assign(row, { left: Math.min(row.left, box.left), right: Math.max(row.right, box.right) });
  }
  if (rows.length < 2) return start;
  const slack = SIDE_SLACK * median(own.map(l => lineHeight(l.quad)));
  const even = (at: (row: { left: number; right: number }) => number): boolean => {
    const edges = rows.map(at);
    return Math.max(...edges) - Math.min(...edges) <= slack;
  };
  const aligned: Readonly<Record<Side, boolean>> = { left: even(r => r.left), center: even(r => (r.left + r.right) / 2), right: even(r => r.right) };
  const order: readonly Side[] = rtl ? ['right', 'center', 'left'] : SIDES;
  return order.find(side => aligned[side]) ?? start;
}

const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v);

function readBlock(v: unknown): Block | null {
  if (!isObject(v)) return null;
  const { x, y, width, height, line, text, bg, fg } = v;
  const align = SIDES.find(s => s === v['align']);
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number' || typeof line !== 'number') return null;
  if (![x, y, width, height, line].every(Number.isFinite) || (text !== null && typeof text !== 'string') || !isColor(bg) || !isColor(fg) || !align) return null;
  return { x, y, width, height, line, text, align, bg, fg };
}

// 译文页收到的一版内容；有一项格式不对时为 null
export function readSheet(v: unknown): Sheet | null {
  if (!isObject(v) || !Array.isArray(v['blocks'])) return null;
  const { rev, width, height, backdrop } = v;
  if (typeof rev !== 'number' || typeof width !== 'number' || typeof height !== 'number' || ![rev, width, height].every(Number.isFinite)) return null;
  if (typeof backdrop !== 'number' || !(backdrop >= 0 && backdrop <= 1)) return null;
  const blocks = v['blocks'].map(readBlock);
  return blocks.includes(null) ? null : { rev, width, height, backdrop, blocks: blocks.filter(b => b !== null) };
}
