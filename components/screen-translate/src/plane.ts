// 由若干点的距离倒数拟合平面(纯函数)。平面上各点的距离倒数是视线正切的一次函数：w = a·x + b·y + c，
// 左右眼匹配的误差换算成距离倒数后各点相同，因此直接在距离倒数上拟合。
// 以截断的残差平方降低离群点的影响：截断由平缓逐步收紧，每一步按残差更新各点的权重，重新求解加权最小二乘。

import { cross, dot, type Vec3 } from '../../_shared/openvr/mat.ts';

// 一个点：x、y 为视线的正切，w 为距离的倒数(1/米)
export interface Sample {
  x: number;
  y: number;
  w: number;
}

// 倾斜方向的先验：a ≈ ka·c、b ≈ kb·c，strength 为其权重。各点不足以确定某一方向的倾斜时，该方向取先验的值
export interface Prior {
  ka: number;
  kb: number;
  strength: number;
}

// 平面的三个系数 [a, b, c]
export type Plane = Vec3;

// 拟合的结果：inliers 为各点的残差是否未超过上限
export interface Fit {
  plane: Plane;
  inliers: boolean[];
}

const GROWTH = 1.4;          // 每一步收紧的倍数
const MAX_STEPS = 100;       // 步数上限
const SETTLED = 1e-6;        // 加权残差平方和的相对变化小于此值时视为收敛
const STIFF = 1e6;           // 将倾斜固定为先验的值时先验的权重

// 平面在视线正切 (x, y) 处的距离倒数
export const inverseAt = ([a, b, c]: Plane, x: number, y: number): number => a * x + b * y + c;

// 各点的残差平方
const errorsOf = (points: readonly Sample[], plane: Plane): number[] => points.map(p => (inverseAt(plane, p.x, p.y) - p.w) ** 2);

// 加权最小二乘，先验作为两个附加方程；无解时为 null
function solve(points: readonly Sample[], weights: readonly number[], { ka, kb, strength }: Prior): Plane | null {
  const rows: [Vec3, Vec3, Vec3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const values: Vec3 = [0, 0, 0];
  const equation = (factors: Vec3, value: number, weight: number): void => {
    for (const i of [0, 1, 2] as const) {
      for (const j of [0, 1, 2] as const) rows[i][j] += weight * factors[i] * factors[j];
      values[i] += weight * factors[i] * value;
    }
  };
  points.forEach((p, i) => equation([p.x, p.y, 1], p.w, weights[i] ?? 0));
  equation([1, 0, -ka], 0, strength);
  equation([0, 1, -kb], 0, strength);
  // 系数矩阵对称：三个行向量两两的叉积除以行列式即为逆矩阵的各列
  const [r0, r1, r2] = rows;
  const columns = [cross(r1, r2), cross(r2, r0), cross(r0, r1)] as const;
  const determinant = dot(r0, columns[0]);
  if (!(determinant > 0)) return null;
  const component = (i: 0 | 1 | 2): number => (values[0] * columns[0][i] + values[1] * columns[1][i] + values[2] * columns[2][i]) / determinant;
  return [component(0), component(1), component(2)];
}

// 从全部点出发，逐步降低离群点的权重；bound 为非离群点残差平方的上限。没有点或无解时为 null
function anneal(points: readonly Sample[], prior: Prior, bound: number): Plane | null {
  if (!points.length) return null;
  let plane = solve(points, points.map(() => 1), prior);
  if (!plane) return null;
  let errors = errorsOf(points, plane);
  const worst = Math.max(...errors);
  // 最大残差未明显超过上限时，没有需要剔除的点
  if (2 * worst <= bound) return plane;
  let mu = bound / (2 * worst - bound);
  let last = Infinity;
  for (let step = 0; step < MAX_STEPS; step++) {
    const low = mu / (mu + 1) * bound;
    const high = (mu + 1) / mu * bound;
    const weights = errors.map(e => (e <= low ? 1 : e >= high ? 0 : Math.sqrt(bound * mu * (mu + 1) / e) - mu));
    plane = solve(points, weights, prior);
    if (!plane) return null;
    errors = errorsOf(points, plane);
    const sum = errors.reduce((s, e, i) => s + (weights[i] ?? 0) * e, 0);
    if (weights.every(w => w === 0 || w === 1) && Math.abs(sum - last) <= SETTLED * Math.max(sum, bound)) break;
    last = sum;
    mu *= GROWTH;
  }
  return plane;
}

// 拟合平面；limit 为非离群点残差的上限(1/米)。没有点或无解时为 null。
// 远近两层文字可能被拟合为同一个倾斜平面：另将倾斜固定为先验的值选出其中一层，仅以该层的点重新拟合，取截断残差之和较小的结果
export function fitPlane(points: readonly Sample[], prior: Prior, limit: number): Fit | null {
  const bound = limit * limit;
  const inliersOf = (plane: Plane): boolean[] => errorsOf(points, plane).map(e => e <= bound);
  const costOf = (plane: Plane): number => errorsOf(points, plane).reduce((s, e) => s + Math.min(e, bound), 0);
  const whole = anneal(points, prior, bound);
  if (!whole) return null;
  const level = anneal(points, { ...prior, strength: STIFF }, bound);
  const inLayer = level ? inliersOf(level) : [];
  const layer = anneal(points.filter((_, i) => inLayer[i]), prior, bound);
  const plane = layer && costOf(layer) < costOf(whole) ? layer : whole;
  return { plane, inliers: inliersOf(plane) };
}
