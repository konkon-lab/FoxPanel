// 不碰原生库的 Vr 和 Gpu：每次调用都记下来，悬浮窗口、动作、空间配置、纹理放在内存里；设备姿态、按键、哪个方法出错由外部设定。
// 测试和模拟模式(sim.ts)用。站立空间的姿态由外部设定，原始空间的按「原始空间到站立空间的变换」(base)换算。

import { isObject } from '../shared/util.ts';
import type { ActiveSet, Analog, Backend, Block, Box, Digital, Frustum, Gpu, Handle, Mapped, NativeHit, Origin, Pose, Quad, ReadFormat, TextureInfo, Tip, Vr } from './backend.ts';
import { IDENTITY, invert, mul, type Mat34, type Vec3 } from '../shared/xr-mat.ts';

// 一次调用：哪个对象、方法名、参数
export interface Call {
  on: 'vr' | 'gpu';
  name: string;
  args: readonly unknown[];
}

// 调用记录，和按方法名设的出错
class Recorder {
  readonly calls: Call[];
  private readonly on: Call['on'];
  private readonly failures = new Map<string, string>();

  constructor(on: Call['on'], calls: Call[]) {
    this.on = on;
    this.calls = calls;
  }

  // 让方法 name 每次调用都抛出 message；null 时恢复
  fail(name: string, message: string | null): void {
    if (message === null) this.failures.delete(name);
    else this.failures.set(name, message);
  }

  // 方法 name 各次调用的参数
  args(name: string): (readonly unknown[])[] {
    return this.calls.filter(c => c.on === this.on && c.name === name).map(c => c.args);
  }

  protected note(name: string, ...args: unknown[]): void {
    this.calls.push({ on: this.on, name, args });
    const message = this.failures.get(name);
    if (message !== undefined) throw new Error(message);
  }
}

// 假的原生内存：映射着的块按地址登记。拷贝时两头都要在登记着的块里、目标不能是只读的块，否则抛出(真的内存上是访问违例)；
// 没登记的块解除映射时也抛出
export class FakeHeap {
  private next = 0x10000n;
  private readonly blocks = new Map<bigint, { data: Uint8Array; readOnly: boolean }>();

  // 登记一块映射着的内存，返回它的范围；readOnly 为真的不能写
  map(data: Uint8Array, readOnly: boolean): Block {
    const address = this.next;
    this.next += BigInt(data.length) + 0x10000n;
    this.blocks.set(address, { data, readOnly });
    return { address, bytes: data.length };
  }

  unmap(block: Block): void {
    if (!this.blocks.delete(block.address)) throw new Error(`地址 ${block.address} 处没有映射着的内存`);
  }

  // 现在映射着几块
  get mapped(): number {
    return this.blocks.size;
  }

  private at(block: Block, offset: number, bytes: number): { data: Uint8Array; readOnly: boolean } {
    const found = this.blocks.get(block.address);
    if (!found) throw new Error(`访问了没映射的内存 ${block.address}`);
    if (!(offset >= 0 && bytes >= 0 && offset + bytes <= found.data.length && offset + bytes <= block.bytes)) throw new Error(`访问超出了内存块的范围：${offset} + ${bytes} > ${found.data.length}`);
    return found;
  }

  copy(into: Block, at: number, from: Block, offset: number, bytes: number): void {
    const dst = this.at(into, at, bytes);
    const src = this.at(from, offset, bytes);
    if (dst.readOnly) throw new Error(`写了只读的内存 ${into.address}`);
    dst.data.set(src.data.subarray(offset, offset + bytes), at);
  }
}

const NO_DEVICE = 0xffffffff;   // k_unTrackedDeviceIndexInvalid
export const FAKE_MODEL = 'fake_controller';
const KEY_IN_USE = 17;          // 建悬浮窗口时键已被占用的错误码

// 一个悬浮窗口
export interface FakeOverlay {
  handle: Handle;
  key: string;
  name: string;
  visible: boolean;
  meters: number;
  sort: number;
  bounds: [number, number, number, number] | null;
  premultiplied: boolean;
  backside: boolean;
  image: { width: number; height: number; rgba: Uint8Array } | null;
  texture: unknown;
  pose: Mat34;
  origin: Origin | null;        // 绝对位置所在的空间；相对设备时为 null
  device: number | null;        // 跟着哪个设备；绝对位置时为 null
  destroyed: boolean;
}

// 取不到镜像纹理
export class FakeMirrorError extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`取眼睛图像失败 ${code}`);
    this.code = code;
  }
}

// 显卡设备丢了
export class FakeGpuLost extends Error {}

export class FakeVr extends Recorder implements Vr {
  hz = 90;
  model = '';                    // 头显型号
  luid = 0n;
  universe = 0n;
  base: Mat34 | null = IDENTITY;   // 原始空间到站立空间的变换；null = 读不到
  menu = false;
  syncError = 0;                 // waitSync 的返回值
  manifestError = 0;             // setManifest 的返回值
  closed = false;
  readonly apps = new Set<string>();             // 登记过的应用键
  // 建悬浮窗口时报「键已被占用」的键：在之前的线程里建过、没销毁
  readonly leftover = new Map<string, FakeOverlay>();
  readonly stuck = new Set<string>();             // 显示和隐藏都不成功的键
  readonly overlays: FakeOverlay[] = [];          // 建过和找回的全部悬浮窗口(含已销毁的)
  // 求交的结果：悬浮窗口、所在空间里的射线 → 落点
  hit: (overlay: FakeOverlay, source: Vec3, dir: Vec3) => NativeHit | null = () => null;
  // 空间配置：生效的和工作副本(原点在原始空间里，安全边界相对原点)
  live: { standing: Mat34; bounds: Quad[] } = { standing: IDENTITY, bounds: [] };
  working: { standing: Mat34; bounds: Quad[] } | null = null;
  previewing = false;
  commitOk = true;                                // commit 的返回值；为假时不写
  readonly eyeViews = new Set<unknown>();         // 还没还的镜像纹理
  mirrorCode = 0;                                 // 不为 0 时取镜像纹理抛出 FakeMirrorError

  private next = 1;
  private readonly standingPoses = new Map<number, Mat34>();   // 设备序号 → 站立空间里的姿态
  private readonly invalid = new Set<number>();
  private readonly roles = new Map<number, number>();
  private readonly tips = new Map<number, Mat34>();
  private readonly models = new Map<number, string>();
  private readonly ids = new Map<string, Handle>();
  private readonly names = new Map<Handle, string>();
  private readonly pressed = new Map<string, boolean>();     // 「动作 手」→ 按着
  private readonly latched = new Map<string, { down: boolean; changed: boolean }>();
  private readonly sticks = new Map<string, { x: number; y: number }>();
  private active: string[] = [];
  private queue: number[] = [];
  private readonly alive = new Map<Handle, FakeOverlay>();

  constructor(calls: Call[] = []) {
    super('vr', calls);
  }

  // ---------- 外部设定 ----------

  // 设备在站立空间里的姿态；null = 没有这个设备
  setPose(index: number, mat: Mat34 | null): void {
    this.invalid.delete(index);
    if (mat) this.standingPoses.set(index, mat);
    else this.standingPoses.delete(index);
  }

  // 设备的姿态无效，矩阵留着
  losePose(index: number): void { this.invalid.add(index); }

  // 设备在站立空间里的姿态；没有时为 null
  poseOf(index: number): Mat34 | null { return this.standingPoses.get(index) ?? null; }

  setRole(role: number, device: number | null): void {
    if (device === null) this.roles.delete(role);
    else this.roles.set(role, device);
  }

  setTip(device: number, mat: Mat34 | null): void {
    if (mat) this.tips.set(device, mat);
    else this.tips.delete(device);
  }

  setModel(device: number, name: string): void { this.models.set(device, name); }

  // 动作 action 在手 hand 上按下或松开(都写路径)；下一次 activate 起生效
  press(action: string, hand: string, down: boolean): void { this.pressed.set(`${action} ${hand}`, down); }

  // 模拟动作的值
  tilt(action: string, hand: string, x: number, y: number): void { this.sticks.set(`${action} ${hand}`, { x, y }); }

  emit(type: number): void { this.queue.push(type); }

  // 键是 key 的悬浮窗口里最近的那个
  find(key: string): FakeOverlay | undefined { return this.overlays.findLast(o => o.key === key); }

  // 最近一次激活的动作集
  get activeSets(): readonly string[] { return this.active; }

  // 动作集、动作、手的句柄对应的名字
  nameOf(h: Handle): string | undefined { return this.names.get(h); }

  // 悬浮窗口在站立空间里的姿态：附着于设备的按设备的姿态算，原始空间的换到站立空间；算不出时为 null
  where(o: FakeOverlay): Mat34 | null {
    if (o.device !== null) {
      const device = this.invalid.has(o.device) ? undefined : this.standingPoses.get(o.device);
      return device ? mul(device, o.pose) : null;
    }
    return o.origin === 'raw' ? (this.base ? mul(this.base, o.pose) : null) : o.pose;
  }

  // ---------- Vr ----------

  shutdown(): void {
    this.note('shutdown');
    this.closed = true;
  }

  refreshRate(): number { this.note('refreshRate'); return this.hz; }
  headset(): string { this.note('headset'); return this.model; }
  outputLuid(): bigint { this.note('outputLuid'); return this.luid; }
  universeId(): bigint { this.note('universeId'); return this.universe; }
  events(): number[] { this.note('events'); return this.queue.splice(0); }
  roleIndex(role: number): number { this.note('roleIndex', role); return this.roles.get(role) ?? NO_DEVICE; }

  poses(origin: Origin): (index: number) => Pose {
    this.note('poses', origin);
    const taken = new Map(this.standingPoses);
    const invalid = new Set(this.invalid);
    const toRaw = this.base ? invert(this.base) : IDENTITY;
    return index => {
      const mat = taken.get(index);
      if (!mat) return { valid: false, mat: IDENTITY };
      return { valid: !invalid.has(index), mat: origin === 'raw' ? mul(toRaw, mat) : mat };
    };
  }

  rawToStanding(): Mat34 | null { this.note('rawToStanding'); return this.base; }
  dashboard(): boolean { this.note('dashboard'); return this.menu; }
  waitSync(timeoutMs: number): number { this.note('waitSync', timeoutMs); return this.syncError; }

  tip(index: number, hand: Handle): Tip {
    this.note('tip', index, hand);
    const model = this.models.get(index) ?? FAKE_MODEL;
    return { model, mat: model ? this.tips.get(index) ?? null : null };
  }

  installed(key: string): boolean { this.note('installed', key); return this.apps.has(key); }
  addManifest(file: string): number { this.note('addManifest', file); return 0; }
  autoLaunch(key: string): number {
    this.note('autoLaunch', key);
    this.apps.add(key);
    return 0;
  }
  identify(pid: number, key: string): number { this.note('identify', pid, key); return 0; }
  setManifest(file: string): number { this.note('setManifest', file); return this.manifestError; }

  handle(kind: 'set' | 'action' | 'hand', name: string): Handle {
    this.note('handle', kind, name);
    const id = `${kind} ${name}`;
    let h = this.ids.get(id);
    if (h === undefined) {
      h = this.next++;
      this.ids.set(id, h);
      this.names.set(h, name);
    }
    return h;
  }

  activate(sets: readonly ActiveSet[]): void {
    this.note('activate', sets.map(s => ({ ...s })));
    this.active = sets.map(s => this.names.get(s.set) ?? '');
    for (const [key, want] of this.pressed) {
      const down = want && this.isActive(key);
      this.latched.set(key, { down, changed: down !== (this.latched.get(key)?.down ?? false) });
    }
  }

  private isActive(key: string): boolean {
    return this.active.some(set => key.startsWith(`${set}/`));
  }

  private keyOf(action: Handle, hand: Handle): string {
    return `${this.names.get(action) ?? ''} ${this.names.get(hand) ?? ''}`;
  }

  digital(action: Handle, hand: Handle): Digital {
    this.note('digital', action, hand);
    const key = this.keyOf(action, hand);
    if (!this.isActive(key)) return { bound: false, down: false, changed: false, origin: 0 };
    const b = this.latched.get(key) ?? { down: false, changed: false };
    return { bound: true, ...b, origin: Number(hand) };
  }

  analog(action: Handle, hand: Handle): Analog {
    this.note('analog', action, hand);
    const key = this.keyOf(action, hand);
    if (!this.isActive(key)) return { bound: false, x: 0, y: 0, origin: 0 };
    return { bound: true, ...(this.sticks.get(key) ?? { x: 0, y: 0 }), origin: Number(hand) };
  }

  pulse(action: Handle, hand: Handle, seconds: number, strength: number): void { this.note('pulse', action, hand, seconds, strength); }
  openBindings(key: string, set: Handle): number { this.note('openBindings', key, set); return 0; }

  overlay(key: string, name: string): Handle {
    this.note('overlay', key, name);
    const old = this.leftover.get(key);
    if (old) {
      this.leftover.delete(key);
      old.visible = false;
      this.alive.set(old.handle, old);
      this.overlays.push(old);
      return old.handle;
    }
    for (const o of this.alive.values()) if (o.key === key) throw new Error(`创建悬浮窗口 ${key} 失败 ${KEY_IN_USE}`);
    const o: FakeOverlay = {
      handle: this.next++, key, name, visible: false, meters: 1, sort: 0, bounds: null, premultiplied: false, backside: true, image: null, texture: null,
      pose: IDENTITY, origin: null, device: null, destroyed: false,
    };
    this.alive.set(o.handle, o);
    this.overlays.push(o);
    return o.handle;
  }

  // 之前的线程留下的悬浮窗口(键已被占用)
  leave(key: string): FakeOverlay {
    const o: FakeOverlay = {
      handle: this.next++, key, name: key, visible: true, meters: 1, sort: 0, bounds: null, premultiplied: false, backside: true, image: null, texture: null,
      pose: IDENTITY, origin: null, device: null, destroyed: false,
    };
    this.leftover.set(key, o);
    return o;
  }

  destroy(h: Handle): boolean {
    this.note('destroy', h);
    const o = this.alive.get(h);
    if (!o) return false;
    o.visible = false;
    o.destroyed = true;
    this.alive.delete(h);
    return true;
  }

  show(h: Handle): boolean { this.note('show', h); return this.setVisible(h, true); }
  hide(h: Handle): boolean { this.note('hide', h); return this.setVisible(h, false); }

  private setVisible(h: Handle, on: boolean): boolean {
    const o = this.alive.get(h);
    if (!o || this.stuck.has(o.key)) return false;
    o.visible = on;
    return true;
  }

  private change(h: Handle, patch: Partial<FakeOverlay>): void {
    const o = this.alive.get(h);
    if (o) Object.assign(o, patch);
  }

  setWidth(h: Handle, meters: number): void { this.note('setWidth', h, meters); this.change(h, { meters }); }
  setSortOrder(h: Handle, order: number): void { this.note('setSortOrder', h, order); this.change(h, { sort: order }); }
  setTextureBounds(h: Handle, left: number, top: number, right: number, bottom: number): void {
    this.note('setTextureBounds', h, left, top, right, bottom);
    this.change(h, { bounds: [left, top, right, bottom] });
  }
  setPremultiplied(h: Handle, on: boolean): void { this.note('setPremultiplied', h, on); this.change(h, { premultiplied: on }); }
  setBackside(h: Handle, on: boolean): number {
    this.note('setBackside', h, on);
    this.change(h, { backside: on });
    return 0;
  }
  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number {
    this.note('setPixels', h, width, height);
    this.change(h, { image: { width, height, rgba: rgba.slice() }, texture: null });
    return 0;
  }
  setTexture(h: Handle, texture: unknown): number { this.note('setTexture', h, texture); this.change(h, { texture, image: null }); return 0; }
  place(h: Handle, origin: Origin, mat: Mat34): void { this.note('place', h, origin, mat); this.change(h, { pose: mat, origin, device: null }); }
  placeOn(h: Handle, device: number, mat: Mat34): void { this.note('placeOn', h, device, mat); this.change(h, { pose: mat, origin: null, device }); }

  intersect(h: Handle, origin: Origin, source: Vec3, dir: Vec3): NativeHit | null {
    this.note('intersect', h, origin, source, dir);
    const o = this.alive.get(h);
    return o ? this.hit(o, source, dir) : null;
  }

  standing(): Mat34 | null { this.note('standing'); return (this.working ?? this.live).standing; }
  bounds(): Quad[] { this.note('bounds'); return [...(this.working ?? this.live).bounds]; }
  private work(): { standing: Mat34; bounds: Quad[] } {
    this.working ??= { standing: this.live.standing, bounds: [...this.live.bounds] };
    return this.working;
  }
  setStanding(m: Mat34): void { this.note('setStanding', m); this.work().standing = m; }
  setBounds(quads: readonly Quad[]): void { this.note('setBounds', quads); this.work().bounds = [...quads]; }
  showPreview(): void { this.note('showPreview'); this.previewing = true; }
  hidePreview(): void { this.note('hidePreview'); this.previewing = false; }
  commit(): boolean {
    this.note('commit');
    if (!this.commitOk) return false;
    if (this.working) this.live = { standing: this.working.standing, bounds: [...this.working.bounds] };
    return true;
  }
  revert(): void { this.note('revert'); this.working = null; }

  frustum(eye: 0 | 1): Frustum { this.note('frustum', eye); return { left: -1, right: 1, top: eye ? -1.1 : -1, bottom: 1 }; }
  eyeToHead(eye: 0 | 1): Mat34 { this.note('eyeToHead', eye); return [1, 0, 0, eye ? 0.032 : -0.032, 0, 1, 0, 0, 0, 0, 1, 0]; }
  mirror(eye: 0 | 1, device: unknown): unknown {
    this.note('mirror', eye, device);
    if (this.mirrorCode !== 0) throw new FakeMirrorError(this.mirrorCode);
    const view = { eye };
    this.eyeViews.add(view);
    return view;
  }
  releaseMirror(view: unknown): void { this.note('releaseMirror', view); this.eyeViews.delete(view); }
}

// 显卡设备的对象。texture 的 mirror 是它是哪只眼的镜像纹理(不是镜像纹理时为 null)；
// snapshot 是显存里存一块图像的纹理，data 是复制进来的内容(每像素 4 字节，没复制过时全 0)；
// staging 的 data 是它的内容(每行 pitch 字节)，block 是映射着时的范围
export type FakeGpuObject =
  | { kind: 'query'; id: number; released: boolean }
  | { kind: 'texture'; id: number; released: boolean; width: number; height: number; frames: bigint[]; mirror: 0 | 1 | null }
  | { kind: 'snapshot'; id: number; released: boolean; width: number; height: number; format: number; data: Uint8Array }
  | { kind: 'source'; id: number; released: boolean; handle: bigint }
  | { kind: 'staging'; id: number; released: boolean; width: number; height: number; format: number; pitch: number; data: Uint8Array; block: Block | null };

// 假的读回用纹理每行多出的字节里填的值
const FAKE_PADDING = 0xee;

// 假的镜像纹理第 frame 帧里 eye 这只眼 (x, y) 处的像素在内存里的 4 个字节
export function fakeEyePixel(eye: 0 | 1, frame: number, x: number, y: number): [number, number, number, number] {
  return [x & 0xff, y & 0xff, (eye * 100 + frame) & 0xff, 0xff];
}

// 假的显卡设备能读回的格式(DXGI_FORMAT) → 读回用纹理的格式和通道次序
const FAKE_READ_FORMATS: Readonly<Record<number, ReadFormat>> = {
  27: { format: 28, order: 'rgba' }, 28: { format: 28, order: 'rgba' }, 87: { format: 87, order: 'bgra' },
};

export class FakeGpu extends Recorder implements Gpu {
  busy = false;                             // 为真时提交了的命令一直没做完，读回用纹理映射不了
  lost = false;                             // 为真时各方法抛出 FakeGpuLost
  disposed = false;
  eyeSize = { width: 64, height: 48 };      // 镜像纹理的像素
  format = 28;                              // 镜像纹理的格式(DXGI_FORMAT)
  samples = 1;                              // 镜像纹理每像素的采样数
  shared = false;                           // 两只眼的镜像是同一张纹理
  pad = 0;                                  // 读回用纹理每行在像素之后多出的字节
  frame = 0;                                // 镜像纹理现在的内容是第几帧
  readonly objects: FakeGpuObject[] = [];
  readonly device = { fake: 'device' };
  private readonly heap: FakeHeap;

  // heap：读回用纹理映射时登记在哪
  constructor(calls: Call[], heap: FakeHeap) {
    super('gpu', calls);
    this.heap = heap;
  }

  live(): FakeGpuObject[] { return this.objects.filter(o => !o.released); }

  private working(): void {
    if (this.disposed) throw new Error('设备已释放');
    if (this.lost) throw new FakeGpuLost('显卡设备已丢失');
  }

  private add<T extends FakeGpuObject>(o: T): T {
    this.objects.push(o);
    return o;
  }

  private own(obj: unknown): FakeGpuObject | undefined { return this.objects.find(o => o === obj); }

  createQuery(): unknown {
    this.note('createQuery');
    this.working();
    return this.add({ kind: 'query', id: this.objects.length + 1, released: false });
  }

  createTexture(width: number, height: number): unknown {
    this.note('createTexture', width, height);
    this.working();
    return this.add({ kind: 'texture', id: this.objects.length + 1, released: false, width, height, frames: [], mirror: null });
  }

  beginCopy(handle: bigint, dst: unknown, query: unknown): unknown {
    this.note('beginCopy', handle, dst, query);
    this.working();
    const texture = this.own(dst);
    if (texture?.kind !== 'texture' || texture.released) throw new Error('复制的目标不是可用的纹理');
    texture.frames.push(handle);
    return this.add({ kind: 'source', id: this.objects.length + 1, released: false, handle });
  }

  done(query: unknown): boolean {
    this.note('done', query);
    this.working();
    return !this.busy;
  }

  release(obj: unknown): void {
    this.note('release', obj);
    if (obj === null || obj === undefined) return;
    const o = this.own(obj);
    if (!o) return;
    if (o.released) throw new Error(`${o.kind} ${o.id} 被重复释放`);
    if (o.kind === 'staging' && o.block) throw new Error(`staging ${o.id} 还映射着就被释放`);
    o.released = true;
  }

  dispose(): void {
    this.note('dispose');
    this.disposed = true;
  }

  // 镜像纹理：视图是 FakeVr.mirror 给的 { eye }；每次给一个新的引用，是不是同一张纹理由 same 回答
  textureOf(view: unknown): unknown {
    this.note('textureOf', view);
    this.working();
    const eye = isObject(view) && view['eye'] === 1 ? 1 : 0;
    return this.add({ kind: 'texture', id: this.objects.length + 1, released: false, ...this.eyeSize, frames: [], mirror: eye });
  }

  describe(texture: unknown): TextureInfo {
    this.note('describe', texture);
    const t = this.own(texture);
    if (t?.kind === 'snapshot') return { width: t.width, height: t.height, format: t.format, samples: 1 };
    if (t?.kind !== 'texture') return { width: 0, height: 0, format: 0, samples: 0 };
    return { width: t.width, height: t.height, format: t.mirror === null ? 87 : this.format, samples: t.mirror === null ? 1 : this.samples };
  }

  same(a: unknown, b: unknown): boolean {
    const x = this.own(a);
    const y = this.own(b);
    if (x?.kind !== 'texture' || y?.kind !== 'texture' || x.mirror === null || y.mirror === null) return a === b;
    return this.shared || x.mirror === y.mirror;
  }

  readFormat(format: number): ReadFormat | null {
    return FAKE_READ_FORMATS[format] ?? null;
  }

  createStaging(width: number, height: number, format: number): unknown {
    this.note('createStaging', width, height, format);
    this.working();
    const pitch = width * 4 + this.pad;
    return this.add({
      kind: 'staging', id: this.objects.length + 1, released: false, width, height, format, pitch,
      data: new Uint8Array(pitch * height).fill(FAKE_PADDING), block: null,
    });
  }

  createSnapshot(width: number, height: number, format: number): unknown {
    this.note('createSnapshot', width, height, format);
    this.working();
    return this.add({ kind: 'snapshot', id: this.objects.length + 1, released: false, width, height, format, data: new Uint8Array(width * height * 4) });
  }

  // 复制马上做完：dst 里是 src 这时的内容(镜像纹理的内容按现在的帧号)。来源是镜像纹理或存图像的纹理，目标是存图像的纹理或读回用纹理
  copyBox(dst: unknown, src: unknown, box: Box): void {
    this.note('copyBox', dst, src, box);
    this.working();
    const from = this.own(src);
    const into = this.own(dst);
    const mirror = from?.kind === 'texture' ? from.mirror : null;
    if (!from || from.released || !(from.kind === 'snapshot' || (from.kind === 'texture' && mirror !== null))) throw new Error('复制的来源不是可用的镜像纹理或存图像的纹理');
    if (!into || into.released || !(into.kind === 'snapshot' || (into.kind === 'staging' && !into.block))) throw new Error('复制的目标不是可用的存图像的纹理或没映射着的读回用纹理');
    if (box.right > from.width || box.bottom > from.height) throw new Error(`区域不在 ${from.width}×${from.height} 的纹理里`);
    if (box.right - box.left !== into.width || box.bottom - box.top !== into.height) throw new Error('区域和目标纹理的大小不一样');
    const pitch = into.kind === 'staging' ? into.pitch : into.width * 4;
    for (let y = 0; y < into.height; y++) {
      for (let x = 0; x < into.width; x++) {
        const at = ((box.top + y) * from.width + box.left + x) * 4;
        const pixel = from.kind === 'snapshot' ? from.data.subarray(at, at + 4) : fakeEyePixel(mirror ?? 0, this.frame, box.left + x, box.top + y);
        into.data.set(pixel, y * pitch + x * 4);
      }
    }
  }

  submit(query: unknown): void {
    this.note('submit', query);
    this.working();
  }

  map(staging: unknown): Mapped | null {
    this.note('map', staging);
    this.working();
    const s = this.own(staging);
    if (s?.kind !== 'staging' || s.released) throw new Error('映射的不是可用的读回用纹理');
    if (s.block) throw new Error(`staging ${s.id} 已经映射着`);
    if (this.busy) return null;
    s.block = this.heap.map(s.data, true);
    return { block: s.block, pitch: s.pitch };
  }

  // 设备丢了也能解除映射
  unmap(staging: unknown): void {
    this.note('unmap', staging);
    const s = this.own(staging);
    if (s?.kind !== 'staging' || !s.block) throw new Error('解除映射的不是映射着的读回用纹理');
    this.heap.unmap(s.block);
    s.block = null;
  }

  check(): void {
    this.note('check');
    this.working();
  }
}

// 假的探测和连接方式：running 为真时连得上；每次连接建新的 FakeVr、FakeGpu(都记到 calls 里)
export class FakeBackend implements Backend {
  up = true;                                         // running 的返回值
  connectError: string | null = null;
  readonly calls: Call[] = [];
  readonly heap = new FakeHeap();                    // 这个后端的显卡设备映射的内存都登记在这里
  readonly vrs: FakeVr[] = [];
  readonly gpus: FakeGpu[] = [];
  slept = 0;                                         // sleep 一共等了多少毫秒
  setup: (vr: FakeVr) => void = () => {};            // 每次连接时调整新建的 FakeVr

  get vr(): FakeVr | undefined { return this.vrs.at(-1); }
  get gpuNow(): FakeGpu | undefined { return this.gpus.at(-1); }

  running(): boolean { return this.up; }

  connect(): Vr {
    if (this.connectError) throw new Error(this.connectError);
    const vr = new FakeVr(this.calls);
    this.setup(vr);
    this.vrs.push(vr);
    return vr;
  }

  gpu(): Gpu {
    const gpu = new FakeGpu(this.calls, this.heap);
    this.gpus.push(gpu);
    return gpu;
  }

  sleep(ms: number): void { this.slept += ms; }
  lost(e: unknown): boolean { return e instanceof FakeGpuLost; }
  mirrorError(e: unknown): number | null { return e instanceof FakeMirrorError ? e.code : null; }
}
