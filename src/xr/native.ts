// 运行时的原生实现：openvr_api.dll 的各个函数表和 D3D11 设备(koffi)。各方法是函数表里对应一项的薄封装。

import koffi from 'koffi';
import { isObject } from '../shared/util.ts';
import { closeIn, copyBetween, createEvent, exited, handOver, MappedMemory, openPeer, setEvent } from '../shared/xr-memory.ts';
import type { ActiveSet, Analog, Backend, Block, Box, Digital, Gpu, Handle, Ipc, Mapped, NativeHit, Origin, Pose, Quad, ReadFormat, Tip, Vr } from './backend.ts';
import { GpuLost } from '../native/com.ts';
import { closeHandle, duplicateInto } from '../native/handles.ts';
import { D3D } from './native/device.ts';
import { closeOpenVr, openTables, runtimeRunning, useOpenVrDll } from './native/entry.ts';
import { EyeSource, MirrorError } from './native/eye.ts';
import { loadLib } from '../native/ffi.ts';
import { IDENTITY, invert, type Mat34, type Vec3 } from '../shared/xr-mat.ts';
import type { Tables } from './native/protos.ts';
import {
  CONFIG_LIVE, DEFAULT_HZ, EVENTS_MAX, FLAG_NO_BACKSIDE, FLAG_PREMULTIPLIED, HMD_DEVICE, HmdQuad, matrixOf, MAX_DEVICES, ORIGIN_RAW, ORIGIN_STANDING, OVERLAY_KEY_IN_USE,
  PROP_DISPLAY_FREQUENCY, PROP_MODEL_NUMBER, PROP_RENDER_MODEL, PROP_UNIVERSE_ID, RGBA_BYTES, SIZE, TEXTURE_DIRECTX, TRACKING_OK, TrackedDevicePose, type RawPose,
} from './native/structs.ts';

const NAME_BYTES = 1024;              // 读设备型号和模型名的缓冲大小(字节)
const PULSE_HZ = 160;                 // 手柄振动的频率(Hz)
const TIMER_HIGH_RESOLUTION = 0x2;    // CREATE_WAITABLE_TIMER_HIGH_RESOLUTION
const TIMER_ALL_ACCESS = 0x1f0003;
const INFINITE = 0xffffffff;
const TICKS_PER_MS = 10000;           // 计时器的时间单位是 100 纳秒

type XrTables = Pick<Tables, 'system' | 'overlay' | 'actions' | 'applications' | 'renderModels' | 'compositor' | 'chaperone'>;

const originOf = (o: Origin): number => (o === 'raw' ? ORIGIN_RAW : ORIGIN_STANDING);

// koffi 读出的 { v: [x, y, z] }
function vec(raw: unknown): Vec3 {
  const v = isObject(raw) ? raw['v'] : null;
  const list = Array.isArray(v) ? v.map(Number) : [];
  return [list[0] ?? 0, list[1] ?? 0, list[2] ?? 0];
}

// 为 count 块安全边界分配内存供 use 使用，用完释放(koffi.alloc 的内存不随垃圾回收释放)
function withQuads<T>(count: number, use: (buf: unknown) => T): T {
  const buf: unknown = koffi.alloc(HmdQuad, count);
  try {
    return use(buf);
  } finally {
    koffi.free(buf);
  }
}

function bind(t: XrTables) {
  const s = t.system;
  const o = t.overlay;
  const a = t.actions;
  const p = t.applications;
  const c = t.chaperone;
  return {
    poses: s.fn<[number, number, unknown, number], void>('GetDeviceToAbsoluteTrackingPose'),
    rawToStanding: s.fn<[], unknown>('GetRawZeroPoseToStandingAbsoluteTrackingPose'),
    roleIndex: s.fn<[number], number>('GetTrackedDeviceIndexForControllerRole'),
    stringProp: s.fn<[number, number, Buffer, number, number[]], number>('GetStringTrackedDeviceProperty'),
    floatProp: s.fn<[number, number, number[]], number>('GetFloatTrackedDeviceProperty'),
    uint64Prop: s.fn<[number, number, number[]], unknown>('GetUint64TrackedDeviceProperty'),
    outputDevice: s.fn<[bigint[], number, null], void>('GetOutputDevice'),
    pollEvent: s.fn<[Record<string, unknown>, number], boolean>('PollNextEvent'),
    find: o.fn<[string, Handle[]], number>('FindOverlay'),
    create: o.fn<[string, string, Handle[]], number>('CreateOverlay'),
    destroy: o.fn<[Handle], number>('DestroyOverlay'),
    show: o.fn<[Handle], number>('ShowOverlay'),
    hide: o.fn<[Handle], number>('HideOverlay'),
    width: o.fn<[Handle, number], number>('SetOverlayWidthInMeters'),
    sortOrder: o.fn<[Handle, number], number>('SetOverlaySortOrder'),
    flag: o.fn<[Handle, number, boolean], number>('SetOverlayFlag'),
    raw: o.fn<[Handle, Uint8Array, number, number, number], number>('SetOverlayRaw'),
    texture: o.fn<[Handle, object], number>('SetOverlayTexture'),
    bounds: o.fn<[Handle, object], number>('SetOverlayTextureBounds'),
    transform: o.fn<[Handle, number, object], number>('SetOverlayTransformAbsolute'),
    transformOn: o.fn<[Handle, number, object], number>('SetOverlayTransformTrackedDeviceRelative'),
    intersect: o.fn<[Handle, object, Record<string, unknown>], boolean>('ComputeOverlayIntersection'),
    dashboard: o.fn<[], boolean>('IsDashboardVisible'),
    waitSync: o.fn<[number], number>('WaitFrameSync'),
    manifest: a.fn<[string], number>('SetActionManifestPath'),
    setHandle: a.fn<[string, Handle[]], number>('GetActionSetHandle'),
    actionHandle: a.fn<[string, Handle[]], number>('GetActionHandle'),
    handHandle: a.fn<[string, Handle[]], number>('GetInputSourceHandle'),
    update: a.fn<[object | null, number, number], number>('UpdateActionState'),
    digital: a.fn<[Handle, Record<string, unknown>, number, Handle], number>('GetDigitalActionData'),
    analog: a.fn<[Handle, Record<string, unknown>, number, Handle], number>('GetAnalogActionData'),
    haptic: a.fn<[Handle, number, number, number, number, Handle], number>('TriggerHapticVibrationAction'),
    bindings: a.fn<[string, Handle, Handle, boolean], number>('OpenBindingUI'),
    addManifest: p.fn<[string, boolean], number>('AddApplicationManifest'),
    installed: p.fn<[string], boolean>('IsApplicationInstalled'),
    autoLaunch: p.fn<[string, boolean], number>('SetApplicationAutoLaunch'),
    identify: p.fn<[number, string], number>('IdentifyApplication'),
    component: t.renderModels.fn<[string, string, Handle, object, Record<string, unknown>], boolean>('GetComponentStateForDevicePath'),
    commit: c.fn<[number], boolean>('CommitWorkingCopy'),
    revert: c.fn<[], void>('RevertWorkingCopy'),
    getBounds: c.fn<[unknown, number[]], boolean>('GetWorkingCollisionBoundsInfo'),
    getStanding: c.fn<[Record<string, unknown>], boolean>('GetWorkingStandingZeroPoseToRawTrackingPose'),
    setBounds: c.fn<[unknown, number], void>('SetWorkingCollisionBoundsInfo'),
    setStanding: c.fn<[object], void>('SetWorkingStandingZeroPoseToRawTrackingPose'),
    showPreview: c.fn<[], void>('ShowWorkingSetPreview'),
    hidePreview: c.fn<[], void>('HideWorkingSetPreview'),
  };
}

// 一次连接：tables 是取到的函数表，close 结束这次初始化(测试接在假函数表上时传入)
export class NativeVr implements Vr {
  private readonly f: ReturnType<typeof bind>;
  private readonly eyes: EyeSource;
  private readonly close: () => void;
  private readonly buffers = new Map<Origin, unknown>();   // 两种空间各一块姿态的缓冲，断开时释放
  private readonly origins = new Map<string, number>();    // SteamVR 的按键标识(64 位) → 这次连接里的小编号，从 1 起
  private ended = false;

  constructor(tables: XrTables, close: () => void = closeOpenVr) {
    this.f = bind(tables);
    this.eyes = new EyeSource(tables);
    this.close = close;
  }

  shutdown(): void {
    if (this.ended) return;
    this.ended = true;
    for (const buf of this.buffers.values()) koffi.free(buf);
    this.buffers.clear();
    this.close();
  }

  // ---------- 系统 ----------

  refreshRate(): number {
    const err = [0];
    const hz = this.f.floatProp(HMD_DEVICE, PROP_DISPLAY_FREQUENCY, err);
    return err[0] === 0 && hz > 0 ? hz : DEFAULT_HZ;
  }

  private text(device: number, prop: number): string {
    const buf = Buffer.alloc(NAME_BYTES);
    const err = [0];
    const n = this.f.stringProp(device, prop, buf, buf.length, err);
    return err[0] === 0 && n > 1 && n <= buf.length ? buf.toString('utf8', 0, n - 1) : '';
  }

  headset(): string { return this.text(HMD_DEVICE, PROP_MODEL_NUMBER); }

  outputLuid(): bigint {
    const out = [0n];
    this.f.outputDevice(out, TEXTURE_DIRECTX, null);
    return BigInt(out[0] ?? 0);
  }

  universeId(): bigint {
    const err = [0];
    const v = this.f.uint64Prop(HMD_DEVICE, PROP_UNIVERSE_ID, err);
    if (err[0] !== 0) return 0n;
    if (typeof v === 'bigint') return v;
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? BigInt(v) : 0n;
  }

  events(): number[] {
    const types: number[] = [];
    for (let k = 0; k < EVENTS_MAX; k++) {
      const ev: Record<string, unknown> = {};
      if (!this.f.pollEvent(ev, SIZE.event)) break;
      types.push(Number(ev['eventType'] ?? 0));
    }
    return types;
  }

  roleIndex(role: number): number { return this.f.roleIndex(role); }

  poses(origin: Origin): (index: number) => Pose {
    if (this.ended) return () => ({ valid: false, mat: IDENTITY });
    let buf = this.buffers.get(origin);
    if (buf === undefined) this.buffers.set(origin, buf = koffi.alloc(TrackedDevicePose, MAX_DEVICES));
    this.f.poses(originOf(origin), 0, buf, MAX_DEVICES);
    return index => {
      if (this.ended || index < 0 || index >= MAX_DEVICES) return { valid: false, mat: IDENTITY };
      const p = koffi.decode(buf, index * SIZE.pose, TrackedDevicePose) as RawPose;
      return { valid: p.bPoseIsValid && p.bDeviceIsConnected && p.eTrackingResult === TRACKING_OK, mat: p.mDeviceToAbsoluteTracking.m };
    };
  }

  rawToStanding(): Mat34 | null { return matrixOf(this.f.rawToStanding()); }

  dashboard(): boolean { return this.f.dashboard(); }

  waitSync(timeoutMs: number): number { return this.f.waitSync(timeoutMs); }

  tip(index: number, hand: Handle): Tip {
    const model = this.text(index, PROP_RENDER_MODEL);
    if (!model) return { model, mat: null };
    const out: Record<string, unknown> = {};
    if (!this.f.component(model, 'tip', hand, { bScrollWheelVisible: false }, out)) return { model, mat: null };
    return { model, mat: matrixOf(out['mTrackingToComponentLocal']) };
  }

  // ---------- 应用登记 ----------

  installed(key: string): boolean { return this.f.installed(key); }
  addManifest(file: string): number { return this.f.addManifest(file, false); }
  autoLaunch(key: string): number { return this.f.autoLaunch(key, true); }
  identify(pid: number, key: string): number { return this.f.identify(pid, key); }
  setManifest(file: string): number { return this.f.manifest(file); }

  // ---------- 动作 ----------

  handle(kind: 'set' | 'action' | 'hand', name: string): Handle {
    const out: Handle[] = [0];
    const fn = kind === 'set' ? this.f.setHandle : kind === 'action' ? this.f.actionHandle : this.f.handHandle;
    const e = fn(name, out);
    if (e !== 0) throw new Error(`获取 ${name} 句柄失败 ${e}`);
    return out[0] ?? 0;
  }

  activate(sets: readonly ActiveSet[]): void {
    const active = sets.map(({ set, priority }) => ({ ulActionSet: set, ulRestrictedToDevice: 0, ulSecondaryActionSet: 0, unPadding: 0, nPriority: priority }));
    this.f.update(active.length ? active : null, SIZE.actionSet, active.length);
  }

  digital(action: Handle, hand: Handle): Digital {
    const d: Record<string, unknown> = {};
    if (this.f.digital(action, d, SIZE.digital, hand) !== 0 || !d['bActive']) return { bound: false, down: false, changed: false, origin: 0 };
    return { bound: true, down: d['bState'] === true, changed: d['bChanged'] === true, origin: this.originId(d['activeOrigin']) };
  }

  analog(action: Handle, hand: Handle): Analog {
    const d: Record<string, unknown> = {};
    if (this.f.analog(action, d, SIZE.analog, hand) !== 0 || !d['bActive']) return { bound: false, x: 0, y: 0, origin: 0 };
    return { bound: true, x: Number(d['x'] ?? 0), y: Number(d['y'] ?? 0), origin: this.originId(d['activeOrigin']) };
  }

  // 按键标识换成小编号：同一个按键同一个号，0(不知道)仍是 0；64 位的标识转成 number 会丢低位，按文字比较
  private originId(raw: unknown): number {
    const key = typeof raw === 'bigint' || typeof raw === 'number' ? String(raw) : '0';
    if (key === '0') return 0;
    let id = this.origins.get(key);
    if (id === undefined) this.origins.set(key, id = this.origins.size + 1);
    return id;
  }

  pulse(action: Handle, hand: Handle, seconds: number, strength: number): void { this.f.haptic(action, 0, seconds, PULSE_HZ, strength, hand); }

  openBindings(key: string, set: Handle): number { return this.f.bindings(key, set, 0, true); }

  // ---------- 悬浮窗口 ----------

  overlay(key: string, name: string): Handle {
    const out: Handle[] = [0];
    const e = this.f.create(key, name, out);
    if (e === OVERLAY_KEY_IN_USE && this.f.find(key, out) === 0) {
      const found = out[0] ?? 0;
      this.f.hide(found);
      return found;
    }
    if (e !== 0) throw new Error(`创建悬浮窗口 ${key} 失败 ${e}`);
    return out[0] ?? 0;
  }

  destroy(h: Handle): boolean { return this.f.destroy(h) === 0; }
  show(h: Handle): boolean { return this.f.show(h) === 0; }
  hide(h: Handle): boolean { return this.f.hide(h) === 0; }
  setWidth(h: Handle, meters: number): void { this.f.width(h, meters); }
  setSortOrder(h: Handle, order: number): void { this.f.sortOrder(h, order); }
  setTextureBounds(h: Handle, left: number, top: number, right: number, bottom: number): void { this.f.bounds(h, { uMin: left, vMin: top, uMax: right, vMax: bottom }); }
  setPremultiplied(h: Handle, on: boolean): void { this.f.flag(h, FLAG_PREMULTIPLIED, on); }
  setBackside(h: Handle, on: boolean): number { return this.f.flag(h, FLAG_NO_BACKSIDE, !on); }
  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number { return this.f.raw(h, rgba, width, height, RGBA_BYTES); }
  setTexture(h: Handle, texture: unknown): number { return this.f.texture(h, { handle: texture, eType: TEXTURE_DIRECTX, eColorSpace: 0 }); }
  place(h: Handle, origin: Origin, mat: Mat34): void { this.f.transform(h, originOf(origin), { m: mat }); }
  placeOn(h: Handle, device: number, mat: Mat34): void { this.f.transformOn(h, device, { m: mat }); }

  intersect(h: Handle, origin: Origin, source: Vec3, dir: Vec3): NativeHit | null {
    const r: Record<string, unknown> = {};
    if (!this.f.intersect(h, { vSource: { v: source }, vDirection: { v: dir }, eOrigin: originOf(origin) }, r)) return null;
    const uv = isObject(r['vUVs']) ? r['vUVs']['v'] : null;
    const list = Array.isArray(uv) ? uv.map(Number) : [];
    return { u: list[0] ?? -1, v: list[1] ?? -1, distance: Number(r['fDistance'] ?? 0) };
  }

  // ---------- 空间配置 ----------

  standing(): Mat34 | null {
    const out: Record<string, unknown> = {};
    const kept = this.f.getStanding(out) ? matrixOf(out) : null;
    if (kept) return kept;
    const live = this.rawToStanding();
    return live ? invert(live) : null;
  }

  bounds(): Quad[] {
    const count = [0];
    this.f.getBounds(null, count);
    const n = count[0] ?? 0;
    if (n <= 0) return [];
    return withQuads(n, buf => {
      if (!this.f.getBounds(buf, count)) return [];
      const got = Math.min(n, count[0] ?? 0);
      const quads: Quad[] = [];
      for (let k = 0; k < got; k++) {
        const q = koffi.decode(buf, k * SIZE.quad, HmdQuad) as { vCorners: unknown[] };
        quads.push([vec(q.vCorners[0]), vec(q.vCorners[1]), vec(q.vCorners[2]), vec(q.vCorners[3])]);
      }
      return quads;
    });
  }

  setStanding(m: Mat34): void { this.f.setStanding({ m: [...m] }); }

  setBounds(quads: readonly Quad[]): void {
    if (quads.length === 0) return this.f.setBounds(null, 0);
    withQuads(quads.length, buf => {
      quads.forEach((q, k) => koffi.encode(buf, k * SIZE.quad, HmdQuad, { vCorners: q.map(c => ({ v: [...c] })) }));
      this.f.setBounds(buf, quads.length);
    });
  }

  showPreview(): void { this.f.showPreview(); }
  hidePreview(): void { this.f.hidePreview(); }
  commit(): boolean { return this.f.commit(CONFIG_LIVE); }
  revert(): void { this.f.revert(); }

  // ---------- 眼睛图像 ----------

  frustum(eye: 0 | 1) { return this.eyes.frustum(eye); }
  eyeToHead(eye: 0 | 1): Mat34 { return this.eyes.eyeToHead(eye); }
  mirror(eye: 0 | 1, device: unknown): unknown { return this.eyes.mirror(eye, device); }
  releaseMirror(view: unknown): void { this.eyes.releaseMirror(view); }
}

export class NativeGpu implements Gpu {
  private readonly d3d: D3D;

  constructor(luid: bigint) {
    this.d3d = new D3D(luid);
  }

  get device(): unknown { return this.d3d.devicePointer; }
  createQuery(): unknown { return this.d3d.createQuery(); }
  createTexture(width: number, height: number): unknown { return this.d3d.createTexture(width, height); }
  beginCopy(handle: bigint, dst: unknown, query: unknown): unknown { return this.d3d.beginCopy(handle, dst, query); }
  done(query: unknown): boolean { return this.d3d.done(query); }
  release(obj: unknown): void { this.d3d.release(obj); }
  dispose(): void { this.d3d.dispose(); }
  textureOf(view: unknown): unknown { return this.d3d.textureOf(view); }
  describe(texture: unknown) { return this.d3d.describe(texture); }
  same(a: unknown, b: unknown): boolean { return this.d3d.same(a, b); }
  readFormat(format: number): ReadFormat | null { return this.d3d.readFormat(format); }
  createSnapshot(width: number, height: number, format: number): unknown { return this.d3d.createSnapshot(width, height, format); }
  createStaging(width: number, height: number, format: number): unknown { return this.d3d.createStaging(width, height, format); }
  copyBox(dst: unknown, src: unknown, box: Box): void { this.d3d.copyBox(dst, src, box); }
  submit(query: unknown): void { this.d3d.submit(query); }
  map(staging: unknown): Mapped | null {
    const m = this.d3d.map(staging);
    return m && { block: { address: m.address, bytes: m.bytes }, pitch: m.pitch };
  }
  unmap(staging: unknown): void { this.d3d.unmap(staging); }
  check(): void { this.d3d.alive(); }
  // 把一张 BGRA 纹理读回内存(等 GPU 做完)；模拟模式存结果用
  readback(texture: unknown, width: number, height: number): Uint8Array { return this.d3d.readback(texture, width, height); }
  // 建一张带内容的纹理；模拟模式充当眼睛的镜像纹理
  createFilled(width: number, height: number, format: number, pixels: Uint8Array): unknown { return this.d3d.createFilled(width, height, format, pixels); }
}

// 高精度可等待计时器：首次用到时建，线程结束时随进程回收
interface Timer {
  handle: bigint;
  set(h: bigint, due: bigint[], period: number, fn: null, arg: null, resume: boolean): boolean;
  wait(h: bigint, ms: number): number;
}
let timer: Timer | null = null;

export function sleep(ms: number): void {
  if (!timer) {
    const k = loadLib('kernel32.dll');
    const create = k.func('uint64 __stdcall CreateWaitableTimerExW(void *sa, void *name, uint32 flags, uint32 access)') as (sa: null, name: null, flags: number, access: number) => bigint;
    const handle = create(null, null, TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
    if (!handle) throw new Error('CreateWaitableTimerExW 失败');
    timer = {
      handle,
      set: k.func('bool __stdcall SetWaitableTimer(uint64 h, const int64 *due, int32 period, void *fn, void *arg, bool resume)') as Timer['set'],
      wait: k.func('uint32 __stdcall WaitForSingleObject(uint64 h, uint32 ms)') as Timer['wait'],
    };
  }
  // 负数表示相对时间
  if (!timer.set(timer.handle, [-BigInt(Math.max(1, Math.round(ms * TICKS_PER_MS)))], 0, null, null, false)) throw new Error('SetWaitableTimer 失败');
  timer.wait(timer.handle, INFINITE);
}

// 从 offset 起的 bytes 字节都在 block 里
const holds = (block: Block, offset: number, bytes: number): boolean =>
  Number.isSafeInteger(offset) && Number.isSafeInteger(bytes) && offset >= 0 && bytes >= 0 && offset + bytes <= block.bytes;

// 原生的共享内存、事件、进程句柄
export function nativeIpc(): Ipc {
  return {
    segment: size => {
      const mem = MappedMemory.create(size);
      return { mem, handle: mem.handle, close: () => mem.close() };
    },
    section: bytes => {
      const mem = MappedMemory.create(bytes);
      return { block: { address: mem.address, bytes }, detach: () => mem.detach(), close: () => mem.close() };
    },
    copy: (into, at, from, offset, bytes) => {
      if (!holds(into, at, bytes) || !holds(from, offset, bytes)) throw new RangeError(`拷贝 ${bytes} 字节超出了内存块的范围`);
      copyBetween(into.address + BigInt(at), from.address + BigInt(offset), bytes);
    },
    handOver,
    event: createEvent,
    signal: h => { setEvent(h); },
    close: h => { closeHandle(h); },
    peer: openPeer,
    duplicate: (peer, h) => duplicateInto(peer.handle, h),
    closeIn: (peer, h) => { closeIn(peer, h); },
    exited,
  };
}

// 原生的探测和连接方式；dll 是 openvr_api.dll 的路径
export function nativeBackend(dll: string): Backend {
  useOpenVrDll(dll);
  return {
    running: runtimeRunning,
    connect: () => {
      const tables = openTables(['system', 'overlay', 'actions', 'applications', 'renderModels', 'compositor', 'chaperone']);
      try {
        return new NativeVr(tables);
      } catch (e) {
        closeOpenVr();
        throw e;
      }
    },
    gpu: luid => new NativeGpu(luid),
    sleep,
    lost: e => e instanceof GpuLost,
    mirrorError: e => (e instanceof MirrorError ? e.code : null),
  };
}
