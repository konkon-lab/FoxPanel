// 检测模型输出的后处理：概率图(每个像素是文字的概率，0–1)→ 各行文字的四边形。
// 做法：二值化，按 8 连通分成块，每块取最小面积的外接矩形，按矩形里的平均概率筛，再把矩形向外扩一圈，换回原图的坐标。
// 连通块含孔洞时仅输出外轮廓的框。

import type { Quad } from './ocr-protocol.ts';

export const DB_THRESH = 0.3;        // 概率大于它的像素算文字(0–1)
export const DB_BOX_THRESH = 0.6;    // 矩形内平均概率低于此值的予以舍弃(0–1)
export const DB_UNCLIP = 1.5;        // 外扩的距离 = 矩形面积 × 它 ÷ 矩形周长
export const DB_MIN_SIDE = 3;        // 外扩前矩形短边小于此值的予以舍弃(概率图像素)；外扩后小于此值加 2 的予以舍弃
export const DB_MAX_BOXES = 1000;    // 单张图输出框数的上限

export interface Box {
  quad: Quad;      // 原图的像素
  score: number;   // 矩形里的平均概率
}

interface Point { x: number; y: number }

// 一个矩形：中心、沿 (ux, uy) 方向的长 w、垂直方向的长 h；(ux, uy) 是单位向量
interface Rect { cx: number; cy: number; ux: number; uy: number; w: number; h: number }

const cross = (o: Point, a: Point, b: Point): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

// 凸包(逆时针或顺时针的一圈，不含共线的点)；不足 3 个不共线的点时返回去重后的点
export function hullOf(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y).filter((p, i, all) => i === 0 || p.x !== all[i - 1]?.x || p.y !== all[i - 1]?.y);
  if (sorted.length < 3) return sorted;
  const half = (source: readonly Point[]): Point[] => {
    const chain: Point[] = [];
    for (const p of source) {
      for (;;) {
        const a = chain.at(-2);
        const b = chain.at(-1);
        if (!a || !b || cross(a, b, p) > 0) break;
        chain.pop();
      }
      chain.push(p);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half(sorted.toReversed())];
}

// 围住这些点的面积最小的矩形：矩形的一条边和凸包的某条边同向。只有一个点时是没有大小的矩形
export function minRect(points: readonly Point[]): Rect {
  const hull = hullOf(points);
  const first = hull[0];
  if (!first) throw new Error('no points');
  let best: Rect = { cx: first.x, cy: first.y, ux: 1, uy: 0, w: 0, h: 0 };
  let area = Infinity;
  for (const [i, p] of hull.entries()) {
    const q = hull[(i + 1) % hull.length] ?? p;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    if (!length) continue;
    const ux = (q.x - p.x) / length;
    const uy = (q.y - p.y) / length;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const s of hull) {
      const u = s.x * ux + s.y * uy;
      const v = s.y * ux - s.x * uy;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const w = maxU - minU;
    const h = maxV - minV;
    if (w * h >= area) continue;
    area = w * h;
    const u = (minU + maxU) / 2;
    const v = (minV + maxV) / 2;
    best = { cx: u * ux - v * uy, cy: u * uy + v * ux, ux, uy, w, h };
  }
  return best;
}

// 矩形的四个角，从左上起顺时针。上边是两对边里较平的那一对(和水平方向的夹角不超过 45°)中靠上的一条，自左而右；
// 因此细高矩形无论向哪侧倾斜，上边均为其靠上的短边
export function cornersOf(r: Rect): [Point, Point, Point, Point] {
  const flat = Math.abs(r.ux) >= Math.abs(r.uy);
  // 上边的方向(朝右)和它的一半长；朝下的方向和侧边的一半长
  const [ex, ey] = flat ? [r.ux, r.uy] : [-r.uy, r.ux];
  const sign = ex < 0 ? -1 : 1;
  const [ax, ay] = [sign * ex, sign * ey];
  const [along, down] = flat ? [r.w / 2, r.h / 2] : [r.h / 2, r.w / 2];
  const at = (sa: number, sd: number): Point => ({ x: r.cx + sa * along * ax - sd * down * ay, y: r.cy + sa * along * ay + sd * down * ax });
  return [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
}

// 矩形里(中心落在矩形内或边上的像素)概率的平均；一个像素都不在里面时为 0
function scoreOf(map: Float32Array, width: number, height: number, r: Rect): number {
  const corners = cornersOf(r);
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map(p => p.x))));
  const x1 = Math.min(width - 1, Math.ceil(Math.max(...corners.map(p => p.x))));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map(p => p.y))));
  const y1 = Math.min(height - 1, Math.ceil(Math.max(...corners.map(p => p.y))));
  const EDGE = 1e-6;   // 算在边上的误差(像素)
  let sum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - r.cx;
      const dy = y - r.cy;
      if (Math.abs(dx * r.ux + dy * r.uy) > r.w / 2 + EDGE || Math.abs(dy * r.ux - dx * r.uy) > r.h / 2 + EDGE) continue;
      sum += map[y * width + x] ?? 0;
      count++;
    }
  }
  return count ? sum / count : 0;
}

// 概率图里的各块：每块给出它边上的像素(上下左右有一个不在块里的)。按每块最上面一行里最左的像素自上而下、自左而右排
function* blobs(map: Float32Array, width: number, height: number): Generator<Point[]> {
  const seen = new Uint8Array(width * height);
  const on = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height && (map[y * width + x] ?? 0) > DB_THRESH;
  const stack: number[] = [];
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || !((map[start] ?? 0) > DB_THRESH)) continue;
    const edge: Point[] = [];
    seen[start] = 1;
    stack.push(start);
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      const x = at % width;
      const y = (at - x) / width;
      if (!on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1)) edge.push({ x, y });
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const next = (y + dy) * width + x + dx;
          if (!on(x + dx, y + dy) || seen[next]) continue;
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    yield edge;
  }
}

// map 是 width × height 的概率图(按行排)，source 是原图的宽高(像素)；返回的四边形是原图的像素，夹在图内
export function boxesOf(map: Float32Array, width: number, height: number, source: { width: number; height: number }): Box[] {
  if (map.length !== width * height) throw new Error(`${map.length} values are not a ${width} × ${height} map`);
  const boxes: Box[] = [];
  const sx = (x: number): number => Math.min(Math.max(Math.round(x * source.width / width), 0), source.width);
  const sy = (y: number): number => Math.min(Math.max(Math.round(y * source.height / height), 0), source.height);
  for (const edge of blobs(map, width, height)) {
    if (boxes.length >= DB_MAX_BOXES) break;
    const rect = minRect(edge);
    if (Math.min(rect.w, rect.h) < DB_MIN_SIDE) continue;
    const score = scoreOf(map, width, height, rect);
    if (score < DB_BOX_THRESH) continue;
    const grow = rect.w * rect.h * DB_UNCLIP / (2 * (rect.w + rect.h));
    const grown = { ...rect, w: rect.w + 2 * grow, h: rect.h + 2 * grow };
    if (Math.min(grown.w, grown.h) < DB_MIN_SIDE + 2) continue;
    const [p0, p1, p2, p3] = cornersOf(grown);
    boxes.push({ quad: [sx(p0.x), sy(p0.y), sx(p1.x), sy(p1.y), sx(p2.x), sy(p2.y), sx(p3.x), sy(p3.y)], score });
  }
  return boxes;
}
