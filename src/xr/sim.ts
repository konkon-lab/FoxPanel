// 模拟模式：环境变量 FOXPANEL_VR_SIM 给一个脚本(JSON)时，运行时不连 SteamVR，用不碰原生库的 Vr(fake.ts)和真的显卡设备跑这个脚本。
// 脚本按时间给头和手的姿态、指尖相对手柄的变换、动作的按下和摇杆，也能让一只手指着一个悬浮窗口上的一点；
// 写了 eyes 时两只眼各有一张镜像纹理(真的显卡设备上带内容的纹理，内容每帧不同)，没写时取不到眼睛图像；
// 结束时把每个贴着纹理或图像的悬浮窗口的画面存成 PNG，各悬浮窗口(位置、宽度、显示和隐藏的时间)记成 JSON。脚本只跑一次。
// 面板级的东西(哪块面板、指点事件)不在这里，由用运行时的组件自己记。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { isObject } from '../shared/util.ts';
import type { Backend, Gpu, Handle, NativeHit, Vr } from './backend.ts';
import { FakeMirrorError, FakeVr, type FakeOverlay } from './fake.ts';
import { GpuLost } from '../native/com.ts';
import { applyDir, applyPoint, IDENTITY, invert, mul, type Mat34, type Vec3 } from '../shared/xr-mat.ts';
import { ROLE_LEFT, ROLE_RIGHT } from './native/structs.ts';

export const SIM_ENV = 'FOXPANEL_VR_SIM';   // 环境变量：模拟脚本的路径

const SIDES = ['left', 'right'] as const;
type Side = typeof SIDES[number];
const ROLE: Record<Side, number> = { left: ROLE_LEFT, right: ROLE_RIGHT };
const DEVICE: Record<Side, number> = { left: 1, right: 2 };   // 两只手的设备序号
const HAND: Record<Side, string> = { left: '/user/hand/left', right: '/user/hand/right' };

const HEAD: Mat34 = [1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 1, 0];   // 脚本没给头的姿态时：站在原点、眼睛高 1.6 米、朝 -Z 看
const HZ = 90;
const HZ_MIN = 1;
const HZ_MAX = 1000;
const AIM_DISTANCE = 0.3;              // 指着悬浮窗口上一点时手离它多远(米)
const PARALLEL_EPSILON = 1e-9;
const NO_MIRROR = 1;                   // 模拟模式里取不到镜像纹理(EVRCompositorError_RequestFailed)
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_RGBA_8 = [8, 6, 0, 0, 0];
const RESULT_FILE = 'result.json';
const SNAP_NAME = /^[a-z0-9-]+$/;
const ACTION = /^\/actions\/[^/]+\/in\/[^/]+$/i;

// 脚本的一步；at = 连上之后多少毫秒做
export type SimStep =
  | { at: number; kind: 'head'; pose: Mat34 }
  | { at: number; kind: 'hand'; hand: Side; pose: Mat34 | null }
  | { at: number; kind: 'tip'; hand: Side; pose: Mat34 }
  // 一只手指着悬浮窗口 layer(SteamVR 里的键以「:layer」结尾的，最近建的那个)纹理上的 (x, y)：0–1，左上角为原点
  | { at: number; kind: 'aim'; hand: Side; layer: string; x: number; y: number }
  | { at: number; kind: 'move'; hand: Side; by: Vec3 }
  | { at: number; kind: 'press'; hand: Side; action: string; down: boolean }   // action 是动作的完整路径
  | { at: number; kind: 'tilt'; hand: Side; action: string; x: number; y: number }
  | { at: number; kind: 'snap'; name: string };                                // 存各悬浮窗口这时的画面「name-键.png」

// 模拟的眼睛图像：两只眼的镜像纹理的像素和各自的格式(DXGI_FORMAT，SIM_EYE_FORMATS 里的)
export interface SimEyes {
  width: number;
  height: number;
  formats: [number, number];
}

export interface SimScript {
  out: string;
  hz: number;
  end: number;
  steps: SimStep[];
  eyes: SimEyes | null;   // 没写时取不到镜像纹理
}

// 模拟的镜像纹理能用的格式：27 R8G8B8A8_TYPELESS、28 R8G8B8A8_UNORM、87 B8G8R8A8_UNORM
export const SIM_EYE_FORMATS: readonly number[] = [27, 28, 87];
const BGRA_FORMAT = 87;
const EYE_SIDE_MAX = 8192;             // 模拟的眼睛图像宽高的上限(像素)

// 模拟的镜像纹理第 frame 帧里 eye 这只眼 (x, y) 处的颜色(RGBA)：红是 x、绿是 y(右眼加 64)、蓝是帧号，各取低 8 位
export function simEyeColor(eye: 0 | 1, frame: number, x: number, y: number): [number, number, number, number] {
  return [x & 0xff, (y + 64 * eye) & 0xff, frame & 0xff, 0xff];
}

// 把一只眼第 frame 帧的整张图像按 format 在内存里的通道次序写进 into(width × height × 4 字节，起点按 4 字节对齐)
export function fillSimEye(into: Uint8Array, eyes: SimEyes, eye: 0 | 1, frame: number): void {
  const { width, height } = eyes;
  const bgra = eyes.formats[eye] === BGRA_FORMAT;
  const words = new Uint32Array(into.buffer, into.byteOffset, width * height);
  const row = Uint32Array.from({ length: width }, (_, x) => (bgra ? (x & 0xff) << 16 : x & 0xff));
  for (let y = 0; y < height; y++) {
    const [, green, blue] = simEyeColor(eye, frame, 0, y);
    const rest = (0xff000000 | (green << 8) | (bgra ? blue : blue << 16)) >>> 0;
    const at = y * width;
    for (let x = 0; x < width; x++) words[at + x] = (row[x] ?? 0) | rest;
  }
}

const isSide = (v: unknown): v is Side => (SIDES as readonly unknown[]).includes(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isMat = (v: unknown): v is Mat34 => Array.isArray(v) && v.length === 12 && v.every(isNumber);
const pair = (v: unknown): [unknown, unknown] => (Array.isArray(v) ? [v[0], v[1]] : [undefined, undefined]);

// 脚本里的一步收窄；格式不对时抛出
function parseStep(raw: unknown, index: number): SimStep {
  const bad = (what: string): never => { throw new Error(`模拟脚本第 ${index + 1} 步：${what}`); };
  if (!isObject(raw)) return bad('应为对象');
  const { at, head, hand, pose, tip, aim, layer, move, press, down, tilt, action, snap } = raw;
  if (!isNumber(at) || at < 0) return bad('at 应为不小于 0 的毫秒数');
  if (head !== undefined) return isMat(head) ? { at, kind: 'head', pose: head } : bad('head 应为 12 个数');
  if (snap !== undefined) return typeof snap === 'string' && SNAP_NAME.test(snap) ? { at, kind: 'snap', name: snap } : bad('snap 应为名称(小写字母、数字和 -)');
  if (!isSide(hand)) return bad('hand 应为 left 或 right');
  if (tilt !== undefined) {
    const [x, y] = pair(tilt);
    if (!(typeof action === 'string' && ACTION.test(action))) return bad('tilt 须指定 action(动作的完整路径)');
    return isNumber(x) && isNumber(y) && Math.abs(x) <= 1 && Math.abs(y) <= 1 ? { at, kind: 'tilt', hand, action, x, y } : bad('tilt 应为两个 -1–1 之间的数');
  }
  if (press !== undefined) {
    return typeof press === 'string' && ACTION.test(press) && typeof down === 'boolean' ? { at, kind: 'press', hand, action: press, down }
      : bad('press 应为动作的完整路径，down 应为 true 或 false');
  }
  if (aim !== undefined) {
    const [x, y] = pair(aim);
    if (typeof layer !== 'string' || !layer) return bad('aim 须指定 layer(悬浮窗口的键)');
    return isNumber(x) && isNumber(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { at, kind: 'aim', hand, layer, x, y } : bad('aim 应为两个 0–1 之间的数');
  }
  if (move !== undefined) {
    const by = Array.isArray(move) ? move as unknown[] : [];
    const [dx, dy, dz] = by;
    return by.length === 3 && isNumber(dx) && isNumber(dy) && isNumber(dz) ? { at, kind: 'move', hand, by: [dx, dy, dz] } : bad('move 应为三个数');
  }
  if (tip !== undefined) return isMat(tip) ? { at, kind: 'tip', hand, pose: tip } : bad('tip 应为 12 个数');
  if (pose === null || isMat(pose)) return { at, kind: 'hand', hand, pose };
  return bad('须包含 head、snap、press、tilt、aim、move、tip、pose 之一，pose 应为 12 个数或 null');
}

// 脚本收窄；dir = 脚本所在的文件夹，out 为相对路径时相对于它，没写时就是它
export function parseScript(raw: unknown, dir: string): SimScript {
  if (!isObject(raw)) throw new Error('模拟脚本应为对象');
  const { out, hz, end, steps, eyes } = raw;
  if (out !== undefined && typeof out !== 'string') throw new Error('模拟脚本：out 应为文件夹路径');
  if (hz !== undefined && !(isNumber(hz) && hz >= HZ_MIN && hz <= HZ_MAX)) throw new Error(`模拟脚本：hz 应为 ${HZ_MIN}–${HZ_MAX} 之间的数`);
  if (!Array.isArray(steps)) throw new Error('模拟脚本：steps 应为数组');
  const list = (steps as unknown[]).map(parseStep);
  list.forEach((s, i) => {
    if (s.at < (list[i - 1]?.at ?? 0)) throw new Error(`模拟脚本第 ${i + 1} 步：at 不能比前一步小`);
  });
  const last = list.at(-1)?.at ?? 0;
  if (!isNumber(end) || end < last) throw new Error('模拟脚本：end 应为不小于最后一步的毫秒数');
  return { out: path.resolve(dir, out ?? '.'), hz: hz ?? HZ, end, steps: list, eyes: eyes === undefined ? null : parseEyes(eyes) };
}

// 脚本里的 eyes 收窄；格式不对时抛出
function parseEyes(raw: unknown): SimEyes {
  const side = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= EYE_SIDE_MAX;
  const { width, height, formats } = isObject(raw) ? raw : {};
  const [left, right] = pair(formats);
  if (!side(width) || !side(height)) throw new Error(`模拟脚本：eyes 的 width、height 应为 1–${EYE_SIDE_MAX} 的整数`);
  if (!isNumber(left) || !isNumber(right) || !SIM_EYE_FORMATS.includes(left) || !SIM_EYE_FORMATS.includes(right)) throw new Error(`模拟脚本：eyes 的 formats 应为两个格式(${SIM_EYE_FORMATS.join('、')})`);
  return { width, height, formats: [left, right] };
}

const el = (v: readonly number[], i: number): number => v[i] ?? 0;

// 射线和悬浮窗口求交，结果和 SteamVR 给的一样：命中区域是以悬浮窗口原点为中心、边长等于宽度的正方形，不分正反面
export function squareHit(source: readonly number[], dir: readonly number[], pose: Mat34, meters: number): NativeHit | null {
  const local = invert(pose);
  const o = applyPoint(local, source);
  const d = applyDir(local, dir);
  if (Math.abs(d[2]) < PARALLEL_EPSILON) return null;
  const t = -o[2] / d[2];
  if (t < 0) return null;
  const u = (o[0] + d[0] * t) / meters + 0.5;
  const v = (o[1] + d[1] * t) / meters + 0.5;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { u, v, distance: t * Math.hypot(el(dir, 0), el(dir, 1), el(dir, 2)) };
}

// 指着悬浮窗口上一点时手的姿态：在这一点正前方 AIM_DISTANCE 米，朝向和悬浮窗口相同；aspect = 纹理的高 / 宽
export function aimPose(layer: Mat34, meters: number, aspect: number, x: number, y: number): Mat34 {
  const p = applyPoint(layer, [(x - 0.5) * meters, (0.5 - y) * meters * aspect, AIM_DISTANCE]);
  const m: Mat34 = [...layer];
  m[3] = p[0];
  m[7] = p[1];
  m[11] = p[2];
  return m;
}

// 像素编成 PNG(RGBA，不预乘)：bgra 为真时输入是预乘透明度的 BGRA(页面的帧)，否则是不预乘的 RGBA(上传的图像)
export function encodePng(width: number, height: number, pixels: Uint8Array, bgra: boolean): Buffer {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      const to = y * stride + 1 + x * 4;
      const a = pixels[from + 3] ?? 0;
      const straight = (c: number | undefined): number => (!bgra ? c ?? 0 : a ? Math.min(255, Math.round((c ?? 0) * 255 / a)) : 0);
      raw[to] = straight(pixels[from + (bgra ? 2 : 0)]);
      raw[to + 1] = straight(pixels[from + 1]);
      raw[to + 2] = straight(pixels[from + (bgra ? 0 : 2)]);
      raw[to + 3] = a;
    }
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const frame = Buffer.alloc(8 + body.length);
    frame.writeUInt32BE(data.length, 0);
    body.copy(frame, 4);
    frame.writeUInt32BE(zlib.crc32(body), 4 + body.length);
    return frame;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set(PNG_RGBA_8, 8);
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 结束时一个悬浮窗口的状态
export interface SimLayer {
  key: string;
  visible: boolean;
  meters: number;
  sort: number;
  pose: Mat34;                         // 最近一次放它的矩阵
  origin: 'standing' | 'raw' | null;   // 绝对位置所在的空间；相对设备时为 null
  device: number | null;
  size: { width: number; height: number } | null;   // 贴着的纹理或图像的像素
  image: string | null;                // 画面存在哪
  shows: { at: number; on: boolean }[];             // 每次显示和隐藏：at = 连上之后多少毫秒
}

export interface SimResult {
  layers: SimLayer[];
}

// 显卡设备加上读回纹理(BGRA，每行 width×4 字节)、建一张带内容的纹理(pixels 按 format 在内存里的通道次序，每行 width×4 字节)
export type SimGpu = Gpu & {
  readback(texture: unknown, width: number, height: number): Uint8Array;
  createFilled(width: number, height: number, format: number, pixels: Uint8Array): unknown;
};

// 模拟的一张镜像纹理：某只眼某一帧的图像。refs 是没还的视图和纹理引用的个数，到 0 时放掉纹理
interface SimMirror {
  eye: 0 | 1;
  frame: number;
  texture: unknown;
  refs: number;
}

export interface SimDeps {
  gpu(luid: bigint): SimGpu;
  save(file: string, data: Buffer | string): void;
  sleep(ms: number): void;
  now(): number;           // 单调时钟(毫秒)
  log(text: string, level?: 'warn' | 'error'): void;
}

// 镜像纹理的来源：取一只眼的视图(取不到时抛出 FakeMirrorError)、还视图
interface SimMirrors {
  take(eye: 0 | 1): unknown;
  give(view: unknown): void;
}

// 推进脚本的 Vr：每帧开头(取事件时)做到了时间的步骤；定拍按脚本的刷新率睡；显示或隐藏成功时告诉 seen；镜像纹理取自 mirrors
class SimVr extends FakeVr {
  private readonly onFrame: (vr: SimVr) => void;
  private readonly seen: (overlay: FakeOverlay, on: boolean) => void;
  private readonly nap: (ms: number) => void;
  private readonly mirrors: SimMirrors;

  constructor(onFrame: (vr: SimVr) => void, seen: (overlay: FakeOverlay, on: boolean) => void, nap: (ms: number) => void, mirrors: SimMirrors) {
    super();
    this.onFrame = onFrame;
    this.seen = seen;
    this.nap = nap;
    this.mirrors = mirrors;
  }

  override events(): number[] {
    this.onFrame(this);
    return super.events();
  }

  override waitSync(timeoutMs: number): number {
    this.nap(Math.min(timeoutMs, 1000 / this.hz));
    return 0;
  }

  override show(h: Handle): boolean { return this.changed(h, true, super.show(h)); }
  override hide(h: Handle): boolean { return this.changed(h, false, super.hide(h)); }

  override mirror(eye: 0 | 1): unknown { return this.mirrors.take(eye); }
  override releaseMirror(view: unknown): void { this.mirrors.give(view); }

  private changed(h: Handle, on: boolean, ok: boolean): boolean {
    const overlay = ok ? this.overlays.findLast(o => o.handle === h && !o.destroyed) : undefined;
    if (overlay) this.seen(overlay, on);
    return ok;
  }
}

// 按脚本跑的连接方式
export function createSim(script: SimScript, deps: SimDeps): Backend {
  let started = false;
  let since = 0;
  let next = 0;
  let finished = false;
  let device: SimGpu | null = null;
  const textures = new Map<unknown, { width: number; height: number }>();   // 还没放掉的常驻纹理 → 像素
  const shows = new Map<string, SimLayer['shows']>();
  const tips = new Map<Side, Mat34>();
  let frames = 0;                                   // 跑过的帧数：镜像纹理的内容每帧不同
  const latest = new Map<0 | 1, SimMirror>();       // 每只眼最近建的镜像纹理
  const views = new Map<unknown, SimMirror>();      // 没还的视图 → 它的镜像纹理
  const held = new Map<unknown, SimMirror>();       // 镜像纹理的指针 → 它(还有引用的)
  let scratch: Uint8Array | null = null;            // 建镜像纹理时放像素的缓冲(建纹理时内容已拷进显存)

  // 少一个引用；没有引用了时放掉纹理
  const unref = (m: SimMirror): void => {
    if (--m.refs > 0) return;
    held.delete(m.texture);
    if (latest.get(m.eye) === m) latest.delete(m.eye);
    device?.release(m.texture);
  };

  // 模拟的镜像纹理：脚本写了 eyes 时每只眼每帧一张带内容的纹理(同一帧里再取给同一张)；没写、还没有显卡设备时取不到
  const mirrors: SimMirrors = {
    take: eye => {
      const { eyes } = script;
      if (!eyes || !device) throw new FakeMirrorError(NO_MIRROR);
      let m = latest.get(eye);
      if (m?.frame !== frames) {
        const bytes = eyes.width * eyes.height * 4;
        if (scratch?.length !== bytes) scratch = new Uint8Array(bytes);
        fillSimEye(scratch, eyes, eye, frames);
        m = { eye, frame: frames, texture: device.createFilled(eyes.width, eyes.height, eyes.formats[eye], scratch), refs: 0 };
        latest.set(eye, m);
        held.set(m.texture, m);
      }
      m.refs++;
      const view = { mirror: eye };
      views.set(view, m);
      return view;
    },
    give: view => {
      const m = views.get(view);
      if (!m) return;
      views.delete(view);
      unref(m);
    },
  };

  const sizeOf = (o: FakeOverlay): { width: number; height: number } | null => {
    if (o.image) return { width: o.image.width, height: o.image.height };
    return textures.get(o.texture) ?? null;
  };

  const fileOf = (key: string): string => key.replace(/[^a-z0-9.-]+/gi, '_');

  // 存一个悬浮窗口的画面；没有画面时不存，返回 null
  const shoot = (o: FakeOverlay, file: string): string | null => {
    const target = path.join(script.out, file);
    if (o.image) {
      deps.save(target, encodePng(o.image.width, o.image.height, o.image.rgba, false));
      return target;
    }
    const size = textures.get(o.texture);
    if (!device || !size) return null;
    deps.save(target, encodePng(size.width, size.height, device.readback(o.texture, size.width, size.height), true));
    return target;
  };

  const live = (vr: SimVr): FakeOverlay[] => {
    const latest = new Map<string, FakeOverlay>();
    for (const o of vr.overlays) if (!o.destroyed) latest.set(o.key, o);
    return [...latest.values()];
  };

  const apply = (vr: SimVr, s: SimStep): void => {
    switch (s.kind) {
      case 'head': return vr.setPose(0, s.pose);
      case 'hand': return vr.setPose(DEVICE[s.hand], s.pose);
      case 'tip':
        tips.set(s.hand, s.pose);
        return vr.setTip(DEVICE[s.hand], s.pose);
      case 'press': return vr.press(s.action, HAND[s.hand], s.down);
      case 'tilt': return vr.tilt(s.action, HAND[s.hand], s.x, s.y);
      case 'snap':
        for (const o of live(vr)) shoot(o, `${s.name}-${fileOf(o.key)}.png`);
        return;
      case 'move': {
        const hand = vr.poseOf(DEVICE[s.hand]);
        if (!hand) return deps.log(`sim: no hand to move (${s.at} ms)`, 'warn');
        const moved: Mat34 = [...hand];
        moved[3] += s.by[0];
        moved[7] += s.by[1];
        moved[11] += s.by[2];
        return vr.setPose(DEVICE[s.hand], moved);
      }
      case 'aim': {
        const o = live(vr).filter(l => l.key.endsWith(`:${s.layer}`)).at(-1);
        const size = o ? sizeOf(o) : null;
        const where = o ? vr.where(o) : null;
        if (!o || !size || !where) return deps.log(`sim: nothing to aim at (${s.at} ms)`, 'warn');
        const aimed = aimPose(where, o.meters, size.height / size.width, s.x, s.y);
        const tip = tips.get(s.hand);
        return vr.setPose(DEVICE[s.hand], tip ? mul(aimed, invert(tip)) : aimed);
      }
    }
  };

  const finish = (vr: SimVr): void => {
    try {
      const result: SimResult = {
        layers: vr.overlays.filter(o => !o.destroyed).map(o => ({
          key: o.key, visible: o.visible, meters: o.meters, sort: o.sort, pose: o.pose, origin: o.origin, device: o.device, size: sizeOf(o),
          image: shoot(o, `${fileOf(o.key)}.png`), shows: shows.get(o.key) ?? [],
        })),
      };
      deps.save(path.join(script.out, RESULT_FILE), JSON.stringify(result, null, 2));
      deps.log(`sim finished: ${script.out}`);
    } catch (e) {
      deps.log(`sim failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  const frame = (vr: SimVr): void => {
    vr.calls.length = 0;
    frames++;
    if (finished) return;
    const elapsed = deps.now() - since;
    for (let s = script.steps[next]; s && s.at <= elapsed; s = script.steps[++next]) apply(vr, s);
    if (elapsed < script.end) return;
    finished = true;
    finish(vr);
  };

  return {
    running: () => !started,
    connect: (): Vr => {
      started = true;
      since = deps.now();
      const vr = new SimVr(frame, (o, on) => {
        if (finished) return;
        const list = shows.get(o.key) ?? [];
        shows.set(o.key, list);
        list.push({ at: Math.round(deps.now() - since), on });
      }, deps.sleep, mirrors);
      vr.hz = script.hz;
      vr.setPose(0, HEAD);
      for (const side of SIDES) {
        vr.setRole(ROLE[side], DEVICE[side]);
        vr.setTip(DEVICE[side], IDENTITY);
      }
      vr.hit = (o, source, dir) => {
        const where = vr.where(o);
        return where ? squareHit(source, dir, where, o.meters) : null;
      };
      return vr;
    },
    // 显卡设备经此包装：记下各常驻纹理的像素；模拟的镜像纹理的视图换成它的纹理，释放时按引用计数
    gpu: luid => {
      const inner = deps.gpu(luid);
      device = inner;
      const wrapped: Gpu = {
        get device() { return inner.device; },
        createQuery: () => inner.createQuery(),
        createTexture: (width, height) => {
          const ptr = inner.createTexture(width, height);
          textures.set(ptr, { width, height });
          return ptr;
        },
        beginCopy: (handle, dst, query) => inner.beginCopy(handle, dst, query),
        done: query => inner.done(query),
        release: obj => {
          const mirror = held.get(obj);
          if (mirror) return unref(mirror);
          textures.delete(obj);
          inner.release(obj);
        },
        dispose: () => {
          for (const m of held.values()) inner.release(m.texture);
          held.clear();
          views.clear();
          latest.clear();
          device = null;
          textures.clear();
          inner.dispose();
        },
        textureOf: view => {
          const mirror = views.get(view);
          if (!mirror) return inner.textureOf(view);
          mirror.refs++;
          return mirror.texture;
        },
        describe: texture => inner.describe(texture),
        same: (a, b) => inner.same(a, b),
        readFormat: format => inner.readFormat(format),
        createSnapshot: (width, height, format) => inner.createSnapshot(width, height, format),
        createStaging: (width, height, format) => inner.createStaging(width, height, format),
        copyBox: (dst, src, box) => inner.copyBox(dst, src, box),
        submit: query => inner.submit(query),
        map: staging => inner.map(staging),
        unmap: staging => inner.unmap(staging),
        check: () => inner.check(),
      };
      return wrapped;
    },
    sleep: deps.sleep,
    lost: e => e instanceof GpuLost,
    mirrorError: e => (e instanceof FakeMirrorError ? e.code : null),
  };
}

// 读脚本文件，用真的显卡设备和文件系统跑；脚本读不出、格式不对时抛出
export function loadSim(file: string, deps: Omit<SimDeps, 'save'>): Backend {
  const full = path.resolve(file);
  const script = parseScript(JSON.parse(fs.readFileSync(full, 'utf8')) as unknown, path.dirname(full));
  deps.log(`sim: ${full}`);
  return createSim(script, {
    ...deps,
    save: (target, data) => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    },
  });
}
