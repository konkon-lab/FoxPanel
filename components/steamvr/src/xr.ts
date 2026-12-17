// 和 VR 运行时(ctx.xr)之间的一层：一次取用里每帧的快照(姿态、手柄、按键、悬浮层的情况)，组件这边的悬浮层表和动作集，
// 图像、振动、绑定界面、SteamVR 的求交。悬浮层表和动作集在帧里随时改，帧末(end)变了才写给运行时，最早下一帧生效。
// 面板空间：这里的姿态、位置、射线共用的坐标系，就是取用时选的那一个空间(followSpace 开着时是锚定空间，关着时是站立空间)。

import type { XrActionSet, XrController, XrDevice, XrFrame, XrHand, XrHandle, XrHit, XrLayer, XrLayerState, XrMat, XrSpace } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { el, IDENTITY, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';

export const MAIN_SET = '/actions/main';   // 平常的动作集
export const PAD_SET = '/actions/pad';     // 手柄输入的动作集

// 数字动作在一只手上的状态：down 是按着，changed 是和上一帧不同
export interface Button {
  down: boolean;
  changed: boolean;
}

// 二维动作的值：x 向右为正、y 向上为正，范围均为 -1–1
export interface Axis {
  x: number;
  y: number;
}

// 一个设备在面板空间里的姿态：valid = 姿态有效且设备连着
export interface Pose {
  valid: boolean;
  mat: Mat34;
}

const NO_POSE: Pose = { valid: false, mat: IDENTITY };

// 运行时给的矩阵(12 个数)换成这里用的；缺的位置按 0
export const matOf = (m: XrMat): Mat34 => [
  el(m, 0), el(m, 1), el(m, 2), el(m, 3), el(m, 4), el(m, 5), el(m, 6), el(m, 7), el(m, 8), el(m, 9), el(m, 10), el(m, 11),
];

// 两个值是否相同：数、文字、布尔直接比，数组和对象逐项比
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

// 组件这边的悬浮层表：键 → 期望状态。改了才记为变了，take 取走整份
export class Layers {
  readonly space: XrSpace;                   // 绝对位置所在的空间
  private readonly table = new Map<string, XrLayer>();
  private changed = false;
  private states: Readonly<Record<string, XrLayerState>> = {};

  constructor(space: XrSpace) {
    this.space = space;
  }

  // 建一层或整个换掉
  put(layer: XrLayer): void {
    if (same(this.table.get(layer.key), layer)) return;
    this.table.set(layer.key, layer);
    this.changed = true;
  }

  // 改一层的几项；没有这一层时不做
  patch(key: string, patch: Partial<Omit<XrLayer, 'key'>>): void {
    const layer = this.table.get(key);
    if (!layer) return;
    const next: XrLayer = { ...layer, ...patch };
    if (same(layer, next)) return;
    this.table.set(key, next);
    this.changed = true;
  }

  remove(key: string): void {
    if (this.table.delete(key)) this.changed = true;
  }

  get(key: string): XrLayer | undefined {
    return this.table.get(key);
  }

  // 运行时报来的一层的情况(最近一帧的)；还没有时为 undefined
  state(key: string): XrLayerState | undefined {
    return this.states[key];
  }

  // 新的一帧：记下各层的情况
  see(states: Readonly<Record<string, XrLayerState>>): void {
    this.states = states;
  }

  // 拆掉全部
  clear(): void {
    if (this.table.size > 0) this.changed = true;
    this.table.clear();
  }

  // 变了时取走整份(之后记为没变)；没变时为 null
  take(): XrLayer[] | null {
    if (!this.changed) return null;
    this.changed = false;
    return [...this.table.values()];
  }
}

// 一次取用：handle 是运行时的把手，space 是面板空间
export class Vr {
  readonly layers: Layers;
  private readonly handle: XrHandle;
  private current: XrFrame | null = null;
  private sets: readonly XrActionSet[] = [];
  private written = '';                                         // 写给运行时的动作集(比较用)
  private readonly hits = new Map<string, XrHit | null>();     // 求交的名目 → 最近回来的结果
  private asked = new Set<string>();                           // 这一帧问过的名目
  private wanted = new Set<string>();                          // 上一帧问过的名目

  constructor(handle: XrHandle, space: XrSpace) {
    this.handle = handle;
    this.layers = new Layers(space);
  }

  get space(): XrSpace {
    return this.layers.space;
  }

  // 新的一帧
  begin(frame: XrFrame): void {
    this.current = frame;
    this.layers.see(frame.layers);
  }

  get frame(): XrFrame | null {
    return this.current;
  }

  // 一个设备这一帧在面板空间里的姿态
  pose(device: XrDevice): Pose {
    const p = this.current?.poses[this.space]?.[device];
    return p ? { valid: p.valid, mat: matOf(p.mat) } : NO_POSE;
  }

  // 一只手的手柄；没有时为 null
  controller(hand: XrHand): XrController | null {
    return this.current?.controllers[hand] ?? null;
  }

  // 数字动作在一只手上的状态；没绑定、动作集没激活时都是假
  button(action: string, hand: XrHand): Button {
    const v = this.current?.actions[action]?.[hand];
    return v?.bound ? { down: v.down, changed: v.changed } : { down: false, changed: false };
  }

  // 二维动作在一只手上的值；没绑定、动作集没激活时为 (0, 0)
  vector(action: string, hand: XrHand): Axis {
    const v = this.current?.actions[action]?.[hand];
    return v?.bound ? { x: v.x, y: v.y } : { x: 0, y: 0 };
  }

  // 激活的动作集(帧末变了才写)
  activate(sets: readonly XrActionSet[]): void {
    this.sets = sets;
  }

  // 上传一张图像(按名字覆盖)
  image(name: string, bitmap: Bitmap): void {
    this.handle.image(name, bitmap.width, bitmap.height, bitmap.rgba);
  }

  pulse(hand: XrHand, action: string, seconds: number, strength: number): void {
    this.handle.pulse(hand, action, seconds, strength);
  }

  bindings(set: string): void {
    this.handle.bindings(set);
  }

  // SteamVR 求交：返回名目 tag 最近回来的结果(没有时为 null)，再为这一帧的射线问一次。
  // 结果晚一两帧回来；回来时这个名目已经不问了的不留
  hit(tag: string, layer: string, source: Vec3, dir: Vec3): XrHit | null {
    this.asked.add(tag);
    this.ask(layer, source, dir).then(hit => {
      if (this.asked.has(tag) || this.wanted.has(tag)) this.hits.set(tag, hit);
    }, () => undefined);
    return this.hits.get(tag) ?? null;
  }

  // SteamVR 求交，等结果
  ask(layer: string, source: Vec3, dir: Vec3): Promise<XrHit | null> {
    return this.handle.hit(layer, source, dir, this.space);
  }

  // 帧末：悬浮层表和动作集变了才写给运行时；这一帧没问过的求交名目忘掉
  end(): void {
    const layers = this.layers.take();
    if (layers) this.handle.setLayers(layers);
    const text = JSON.stringify(this.sets);
    if (text !== this.written) {
      this.written = text;
      this.handle.setActionSets(this.sets);
    }
    for (const tag of this.hits.keys()) if (!this.asked.has(tag)) this.hits.delete(tag);
    this.wanted = this.asked;
    this.asked = new Set();
  }
}
