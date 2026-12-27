// 文字所在的平面(不依赖原生库)：由各窗口的匹配结果拟合平面，窗口随平面倾斜后重新匹配并拟合，
// 再将各行文字沿视线投影到平面上，得到译文覆盖的矩形。

import { applyDir, dot, invert, length, position, scale, type Vec3 } from '../../_shared/mat.ts';
import { rectOn, sightOf, type Rect } from './frame.ts';
import type { EyeShot } from './grab.ts';
import { Matcher, type Match } from './match.ts';
import { median } from './median.ts';
import { cornersOf, type Line } from './ocr-protocol.ts';
import { fitPlane, inverseAt, type Fit, type Plane } from './plane.ts';

export const FARTHEST = 20;           // 平面的最大距离(米)：更远的平面放置在此距离处，朝向与取景矩形一致
const REFINES = 2;                    // 细化的次数
const COARSE_LIMIT = 2;               // 首次拟合时非离群点残差的上限(像素)
const FINE_LIMIT = 1;                 // 细化后拟合时非离群点残差的上限(像素)
const MIN_AGREE = 0.35;               // 支持该平面的窗口占可用窗口的最低比例
const FEW = 3;                        // 支持该平面的窗口少于此数时，其中须有相关系数不低于 LONE_SCORE 的
const LONE_SCORE = 0.9;
const TILT_SPREAD = 0.7;              // 倾斜先验的宽松程度：正切值的标准差，约 35°
const MATCH_NOISE = 0.2;              // 匹配误差的标准差(像素)，用于倾斜先验的权重
const MAX_TILT_DEG = 75;              // 平面法线与视线的夹角超过此角度(度)时不采用测得的倾斜
const DEGREES = 180 / Math.PI;

// 测得的平面：rect 为平面上容纳各行文字的矩形，meters 为文字中心的距离，tilt 为平面与取景矩形所在平面的夹角(度)，
// used、windows 为支持该平面的窗口数和可用的窗口数
export interface TextPlane {
  rect: Rect;
  meters: number;
  tilt: number;
  used: number;
  windows: number;
}

// 两个方向夹角的余弦
const cosine = (a: Vec3, b: Vec3): number => dot(a, b) / (length(a) * length(b));

const average = (values: readonly number[]): number => values.reduce((s, v) => s + v, 0) / values.length;

// 由各窗口的匹配结果拟合平面；limit 为非离群点残差的上限(像素)，倾斜的先验取自取景矩形的法线 normal(主眼坐标系)
function surfaceOf(matches: readonly Match[], normal: Vec3, limit: number): Fit {
  const step = median(matches.map(m => m.window.step));
  const typical = Math.max(1 / FARTHEST, median(matches.map(m => m.w)));
  // 法线为 normal 的平面上，视线 (x, −y, −1) 处的距离倒数与 normal·(x, −y, −1) 成正比
  const prior = { ka: -normal[0] / normal[2], kb: normal[1] / normal[2], strength: (MATCH_NOISE * step / (TILT_SPREAD * typical)) ** 2 };
  const fit = fitPlane(matches.map(({ window, w }) => ({ x: window.x, y: window.y, w })), prior, limit * step);
  if (!fit) throw new Error('no plane fits the windows');
  return fit;
}

// 计算文字所在的平面。main 为识别文字所用的图像，pair 为同一帧另一只眼的图像，lines 为识别出的各行，frame 为取景矩形；
// 每处理一个窗口后等待一次 pause，让出线程。无法计算时抛出写明原因的异常
export async function textPlane(main: EyeShot, pair: EyeShot, lines: readonly Line[], frame: Rect, pause: () => Promise<void>): Promise<TextPlane> {
  const matcher = new Matcher(main, pair);
  const normal = applyDir(invert(main.view.pose), frame.normal);
  const matched = async <T>(items: readonly T[], match: (item: T) => Match | null): Promise<Match[]> => {
    const matches: Match[] = [];
    for (const item of items) {
      const found = match(item);
      if (found) matches.push(found);
      await pause();
    }
    if (!matches.length) throw new Error(`none of ${items.length} windows matched in the other eye`);
    return matches;
  };

  const windows = matcher.windows(lines);
  if (!windows.length) throw new Error('the text has no usable texture');
  const usable = await matched(windows, window => matcher.coarse(window));
  let matches = usable;
  let surface = surfaceOf(matches, normal, COARSE_LIMIT);
  for (let i = 0; i < REFINES; i++) {
    const { plane } = surface;
    matches = await matched(usable, ({ window }) => matcher.fine(window, plane));
    surface = surfaceOf(matches, normal, FINE_LIMIT);
  }

  const { plane, inliers } = surface;
  const support = matches.filter((_, i) => inliers[i]);
  // 首次匹配成功、细化时未能匹配的窗口同样计为不支持
  if (support.length < MIN_AGREE * usable.length) throw new Error(`only ${support.length} of ${usable.length} windows agree on one plane`);
  if (support.length < FEW && support.every(m => m.score < LONE_SCORE)) throw new Error('too few windows matched');
  const centre: Vec3 = [average(support.map(m => m.window.x)), -average(support.map(m => m.window.y)), -1];
  return { ...placed(plane, centre, main, lines, frame), used: support.length, windows: usable.length };
}

// 将拟合的平面换算到站立空间，并将各行文字投影到其上。centre 为文字中心的视线(主眼坐标系)；
// 距离超过 FARTHEST 或倾斜过大时，平面的朝向与取景矩形一致
function placed(plane: Plane, centre: Vec3, { view, box }: EyeShot, lines: readonly Line[], frame: Rect): Pick<TextPlane, 'rect' | 'meters' | 'tilt'> {
  const inverse = inverseAt(plane, centre[0], -centre[1]);
  const meters = length(centre) / Math.max(inverse, 1 / FARTHEST);
  // 站立空间中相对眼睛的平面写作 n·p = 1，n 背向眼睛
  const sight = applyDir(view.pose, centre);
  const measured = applyDir(view.pose, [plane[0], -plane[1], -plane[2]]);
  const facing = scale(frame.normal, length(centre) / meters / dot(frame.normal, sight));
  const reliable = inverse >= 1 / FARTHEST && cosine(measured, sight) >= Math.cos(MAX_TILT_DEG / DEGREES);
  const n = reliable ? measured : facing;
  const rays = lines.map(({ quad }) => cornersOf(quad).map(([x, y]) => applyDir(view.pose, sightOf(view, box.left + x, box.top + y))));
  const rect = rectOn(rays, frame.right, position(view.pose), n, meters);
  if (!rect) throw new Error('the text does not face the eye');
  return { rect, meters, tilt: reliable ? Math.acos(Math.min(1, cosine(n, facing))) * DEGREES : 0 };
}
