// 不碰原生库的 SnapVr、SnapGpu 和连接方式：每一次调用都记下来，悬浮窗口、纹理、眼睛图像的状态放在内存里；
// 头部和手部姿态、按键、视锥、眼睛图像及出错的方法由外部指定。

import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Box } from '../../_shared/d3d/device.ts';
import type { Button, Handle, Pose } from '../../_shared/openvr/base.ts';
import type { EyeFrustum } from '../../_shared/openvr/eye.ts';
import { IDENTITY, type Mat34 } from '../../_shared/openvr/mat.ts';
import { EYE_LEFT, EYE_RIGHT, type Eye } from '../../_shared/openvr/structs.ts';
import type { ConnectOptions, EyeImage, SnapBackend, SnapGpu, SnapLink, SnapVr } from './api.ts';

// 一次调用：哪个对象、方法名、参数
export interface SnapCall {
  on: 'vr' | 'gpu';
  name: string;
  args: readonly unknown[];
}

// 调用记录，和按方法名设的出错
class Recorder<T> {
  readonly calls: SnapCall[];
  private readonly on: SnapCall['on'];
  private readonly failures = new Map<string, string>();

  constructor(on: SnapCall['on'], calls: SnapCall[]) {
    this.on = on;
    this.calls = calls;
  }

  // 让方法 name 每次调用都抛出 message；message 为 null 时恢复正常
  fail(name: keyof T & string, message: string | null): void {
    if (message === null) this.failures.delete(name);
    else this.failures.set(name, message);
  }

  // 方法 name 各次调用的参数，按次序
  args(name: keyof T & string): (readonly unknown[])[] {
    return this.calls.filter(c => c.on === this.on && c.name === name).map(c => c.args);
  }

  // 记录一次调用；该方法被设为出错时抛出异常
  protected note(name: keyof T & string, ...args: unknown[]): void {
    this.calls.push({ on: this.on, name, args });
    const message = this.failures.get(name);
    if (message !== undefined) throw new Error(message);
  }
}

const NO_DEVICE = 0xffffffff;   // k_unTrackedDeviceIndexInvalid：这只手没有设备
const DEFAULT_METERS = 1;       // 悬浮窗口没设过宽度时的宽度(米)
const RGBA_BYTES = 4;           // 一个像素的字节数
const GRIP_KEY = 900;           // 握把这个按键的句柄

// 一个悬浮窗口的状态
export interface FakeSnapOverlay {
  handle: Handle;
  key: string;
  name: string;
  visible: boolean;
  meters: number;          // 宽度(米)
  sort: number;            // 排序
  pose: Mat34;             // 最近一次设置位置时的姿态
  device: number | null;   // 附着的设备；位于站立空间时为 null
  premultiplied: boolean;  // 贴的纹理按预乘透明度画
  image: Bitmap | null;    // 贴的图像，没贴过是 null
  texture: unknown;        // 贴的纹理，没贴过是 null
  destroyed: boolean;
}

export class FakeSnapVr extends Recorder<SnapVr> implements SnapVr {
  hz = 90;                  // refreshRate 的返回值(Hz)
  imageError = 0;           // setPixels 的返回值
  textureError = 0;         // setTexture 的返回值
  priority = 0;             // 最近一次 activate 给的优先级
  closed = false;           // shutdown 调过
  // 两只眼睛的视锥和相对头显的变换
  readonly frustums: Record<Eye, EyeFrustum> = {
    [EYE_LEFT]: { left: -1, right: 1, top: -1, bottom: 1 },
    [EYE_RIGHT]: { left: -1, right: 1, top: -1, bottom: 1 },
  };
  readonly heads: Record<Eye, Mat34> = { [EYE_LEFT]: IDENTITY, [EYE_RIGHT]: IDENTITY };
  // 建过的全部悬浮窗口(含已销毁的)，按次序
  readonly overlays: FakeSnapOverlay[] = [];

  private next = 1;                                       // 下一个句柄
  private readonly live = new Map<Handle, FakeSnapOverlay>();
  private readonly ids = new Map<string, number>();       // 「种类 名字」→ 动作集、动作、输入源的句柄
  private readonly names = new Map<Handle, string>();     // 动作、输入源的句柄 → 名字
  private readonly devices = new Map<number, Mat34>();    // 设备序号 → 姿态；没有的是无效
  private readonly roles = new Map<number, number>();     // 哪只手 → 设备序号
  private readonly wanted = new Map<string, boolean>();   // 「动作名 输入源名」→ 是否按下
  private readonly latched = new Map<string, Button>();   // 最近一次 activate 时各按键的状态
  private readonly pulls = new Map<string, number>();     // 「动作名 输入源名」→ 模拟动作的值；不存在的表示未绑定按键
  private axes = new Map<string, number>();               // 最近一次 activate 时各模拟动作的值
  private readonly bound = new Map<string, Handle | null>();   // 「动作名 输入源名」→ 绑定该动作的按键；不存在的为 GRIP_KEY
  private queue: number[] = [];                           // 待取的事件类型

  // calls：调用记到哪里；和 FakeSnapGpu 给同一个数组时两边的调用按发生的次序排在一起
  constructor(calls: SnapCall[] = []) {
    super('vr', calls);
  }

  // ---------- 外部指定的输入 ----------

  // 设备的姿态；null = 姿态无效。0 号是头显
  setPose(index: number, mat: Mat34 | null): void {
    if (mat) this.devices.set(index, mat);
    else this.devices.delete(index);
  }

  // 一只手(ROLE_LEFT / ROLE_RIGHT)的设备序号；null = 没有设备
  setRole(role: number, device: number | null): void {
    if (device === null) this.roles.delete(role);
    else this.roles.set(role, device);
  }

  // 动作 action 在输入源 source 上按下或松开(都写路径)；下一次 activate 起生效
  press(action: string, source: string, down: boolean): void {
    this.wanted.set(`${action} ${source}`, down);
  }

  // 模拟动作 action 在输入源 source 上的值(都写路径)，null = 这只手上没有绑着它的按键；下一次 activate 起生效
  pull(action: string, source: string, value: number | null): void {
    const key = `${action} ${source}`;
    if (value === null) this.pulls.delete(key);
    else this.pulls.set(key, value);
  }

  // 动作 action 在输入源 source 上绑定的按键(origin 返回的句柄，均写路径)；null = 未知。未指定的均视为绑定在同一按键(GRIP_KEY)上
  bind(action: string, source: string, key: Handle | null): void {
    this.bound.set(`${action} ${source}`, key);
  }

  // 加入一个事件，由下一次 events 取出
  emit(type: number): void {
    this.queue.push(type);
  }

  // 键为 key 的悬浮窗口中最近创建的一个
  find(key: string): FakeSnapOverlay | undefined {
    return this.overlays.findLast(o => o.key === key);
  }

  // ---------- SnapVr ----------

  shutdown(): void {
    this.note('shutdown');
    this.closed = true;
    for (const o of this.live.values()) this.retire(o);
  }

  events(): number[] {
    this.note('events');
    const types = this.queue;
    this.queue = [];
    return types;
  }

  refreshRate(): number {
    this.note('refreshRate');
    return this.hz;
  }

  roleIndex(role: number): number {
    this.note('roleIndex', role);
    return this.roles.get(role) ?? NO_DEVICE;
  }

  poses(): (index: number) => Pose {
    this.note('poses');
    const taken = new Map(this.devices);
    return index => {
      const mat = taken.get(index);
      return mat ? { valid: true, mat } : { valid: false, mat: IDENTITY };
    };
  }

  frustum(eye: Eye): EyeFrustum {
    this.note('frustum', eye);
    return { ...this.frustums[eye] };
  }

  eyeToHead(eye: Eye): Mat34 {
    this.note('eyeToHead', eye);
    return this.heads[eye];
  }

  overlay(key: string, name: string): Handle {
    this.note('overlay', key, name);
    const o: FakeSnapOverlay = { handle: this.next++, key, name, visible: false, meters: DEFAULT_METERS, sort: 0, pose: IDENTITY, device: null, premultiplied: false, image: null, texture: null, destroyed: false };
    this.live.set(o.handle, o);
    this.overlays.push(o);
    return o.handle;
  }

  destroy(h: Handle): void {
    this.note('destroy', h);
    const o = this.live.get(h);
    if (o) this.retire(o);
  }

  show(h: Handle): boolean {
    this.note('show', h);
    return this.setVisible(h, true);
  }

  hide(h: Handle): boolean {
    this.note('hide', h);
    return this.setVisible(h, false);
  }

  setWidth(h: Handle, meters: number): void {
    this.note('setWidth', h, meters);
    const o = this.live.get(h);
    if (o) o.meters = meters;
  }

  setSortOrder(h: Handle, order: number): void {
    this.note('setSortOrder', h, order);
    const o = this.live.get(h);
    if (o) o.sort = order;
  }

  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number {
    this.note('setPixels', h, rgba, width, height);
    const o = this.live.get(h);
    if (o && this.imageError === 0) o.image = { width, height, rgba };
    return this.imageError;
  }

  setTexture(h: Handle, texture: unknown): number {
    this.note('setTexture', h, texture);
    const o = this.live.get(h);
    if (o && this.textureError === 0) o.texture = texture;
    return this.textureError;
  }

  setPremultiplied(h: Handle): void {
    this.note('setPremultiplied', h);
    const o = this.live.get(h);
    if (o) o.premultiplied = true;
  }

  place(h: Handle, mat: Mat34): void {
    this.note('place', h, mat);
    const o = this.live.get(h);
    if (o) Object.assign(o, { pose: mat, device: null });
  }

  placeOn(h: Handle, device: number, mat: Mat34): void {
    this.note('placeOn', h, device, mat);
    const o = this.live.get(h);
    if (o) Object.assign(o, { pose: mat, device });
  }

  handle(kind: 'set' | 'action' | 'source', name: string): Handle {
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

  activate(set: Handle, priority: number): void {
    this.note('activate', set, priority);
    this.priority = priority;
    for (const [key, down] of this.wanted) this.latched.set(key, { down, changed: down !== (this.latched.get(key)?.down ?? false) });
    this.axes = new Map(this.pulls);
  }

  button(action: Handle, source: Handle): Button {
    this.note('button', action, source);
    const b = this.latched.get(`${this.names.get(action) ?? ''} ${this.names.get(source) ?? ''}`);
    return b ? { ...b } : { down: false, changed: false };
  }

  axis(action: Handle, source: Handle): number | null {
    this.note('axis', action, source);
    return this.axes.get(`${this.names.get(action) ?? ''} ${this.names.get(source) ?? ''}`) ?? null;
  }

  origin(kind: 'digital' | 'analog', action: Handle, source: Handle): Handle | null {
    this.note('origin', kind, action, source);
    const key = this.bound.get(`${this.names.get(action) ?? ''} ${this.names.get(source) ?? ''}`);
    return key === undefined ? GRIP_KEY : key;
  }

  // 显示或隐藏一个悬浮窗口；返回是否成功
  private setVisible(h: Handle, on: boolean): boolean {
    const o = this.live.get(h);
    if (!o) return false;
    o.visible = on;
    return true;
  }

  // 销毁一个悬浮窗口
  private retire(o: FakeSnapOverlay): void {
    o.visible = false;
    o.destroyed = true;
    this.live.delete(o.handle);
  }
}

// 假的显卡设备丢了时抛出的错误
export class FakeLost extends Error {}

// 获取的一张眼睛图像：所属眼睛、由其发起的各次读回区域、是否已释放
export interface FakeEyeImage {
  eye: Eye;
  reads: Box[];
  closed: boolean;
}

// 一次读回的令牌
interface FakeRead {
  image: FakeEyeImage;
  bitmap: Bitmap;
}

// SnapGpu 的对象：进度查询、常驻纹理、打开的共享纹理
export type FakeSnapObject =
  | { kind: 'query'; id: number; released: boolean }
  | { kind: 'texture'; id: number; released: boolean; width: number; height: number; frames: bigint[] }   // frames：复制进来的各帧的句柄，按次序
  | { kind: 'source'; id: number; released: boolean; handle: bigint };

// 测试里的眼睛图像：width × height，像素 (x, y) 的红是 x 的低 8 位、绿是 y 的低 8 位、蓝是 0、不透明
export function testImage(width: number, height: number): Bitmap {
  const rgba = new Uint8Array(width * height * RGBA_BYTES);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set([x & 0xff, y & 0xff, 0, 0xff], (y * width + x) * RGBA_BYTES);
  }
  return { width, height, rgba };
}

export class FakeSnapGpu extends Recorder<SnapGpu> implements SnapGpu {
  eye: Bitmap = testImage(200, 200);       // 两只眼睛的图像
  unready = 0;                             // 此后若干次 openEye 不返回图像
  busy = false;                            // 为真时提交了的复制和读回一直没完成
  isLost = false;                          // 为真时模拟设备丢失：获取图像、创建对象、复制、读回、查询进度均抛出 FakeLost
  disposed = false;
  readonly images: FakeEyeImage[] = [];    // 获取过的全部眼睛图像(含已释放的)，按获取顺序
  readonly objects: FakeSnapObject[] = []; // 创建过的全部对象(含已释放的)，按创建顺序
  readonly closed: bigint[] = [];          // 关掉的共享纹理句柄，按次序

  constructor(calls: SnapCall[] = []) {
    super('gpu', calls);
  }

  // 尚未释放的对象
  live(): FakeSnapObject[] {
    return this.objects.filter(o => !o.released);
  }

  // ---------- 眼睛的图像 ----------

  openEye(eye: Eye): EyeImage | null {
    this.note('openEye', eye);
    this.working();
    if (this.unready > 0) {
      this.unready--;
      return null;
    }
    const source = this.eye;
    const image: FakeEyeImage = { eye, reads: [], closed: false };
    this.images.push(image);
    return {
      width: source.width,
      height: source.height,
      begin: (box: Box): unknown => {
        this.working();
        if (image.closed) throw new Error('眼睛图像已释放');
        const { left, top, right, bottom } = box;
        const inside = [left, top, right, bottom].every(Number.isInteger) && left >= 0 && top >= 0 && right > left && bottom > top && right <= source.width && bottom <= source.height;
        if (!inside) throw new Error(`区域 ${left},${top}–${right},${bottom} 不在 ${source.width}×${source.height} 的纹理里`);
        image.reads.push(box);
        const width = right - left;
        const rgba = new Uint8Array(width * (bottom - top) * RGBA_BYTES);
        for (let y = top; y < bottom; y++) {
          rgba.set(source.rgba.subarray((y * source.width + left) * RGBA_BYTES, (y * source.width + right) * RGBA_BYTES), (y - top) * width * RGBA_BYTES);
        }
        const read: FakeRead = { image, bitmap: { width, height: bottom - top, rgba } };
        return read;
      },
      close: (): void => {
        if (image.closed) throw new Error('眼睛图像被重复释放');
        image.closed = true;
      },
    };
  }

  poll(token: unknown): Bitmap | null {
    this.note('poll', token);
    this.working();
    const read = token as FakeRead;
    if (read.image.closed) throw new Error('眼睛图像已释放');
    return this.busy ? null : read.bitmap;
  }

  lost(error: unknown): boolean {
    return error instanceof FakeLost;
  }

  // ---------- 页面的帧 ----------

  createQuery(): unknown {
    this.note('createQuery');
    this.working();
    return this.add({ kind: 'query', id: this.objects.length + 1, released: false });
  }

  createTexture(width: number, height: number): unknown {
    this.note('createTexture', width, height);
    this.working();
    return this.add({ kind: 'texture', id: this.objects.length + 1, released: false, width, height, frames: [] });
  }

  beginCopy(handle: bigint, dst: unknown, query: unknown): unknown {
    this.note('beginCopy', handle, dst, query);
    this.working();
    if (this.closed.includes(handle)) throw new Error(`共享纹理句柄 ${handle} 已经关掉`);
    const texture = this.own(dst);
    if (texture?.kind !== 'texture' || texture.released) throw new Error('复制的目标不是可用的纹理');
    const q = this.own(query);
    if (q?.kind !== 'query' || q.released) throw new Error('复制用的不是可用的查询');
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
    if (!o) throw new Error('释放的对象不是由本设备创建的');
    if (o.released) throw new Error(`${o.kind} ${o.id} 被重复释放`);
    o.released = true;
  }

  closeHandle(handle: bigint): void {
    this.note('closeHandle', handle);
    this.closed.push(handle);
  }

  dispose(): void {
    this.note('dispose');
    this.alive();
    this.disposed = true;
  }

  private add(o: FakeSnapObject): FakeSnapObject {
    this.objects.push(o);
    return o;
  }

  // obj 是这里建的对象时取出它
  private own(obj: unknown): FakeSnapObject | undefined {
    return this.objects.find(o => o === obj);
  }

  // 设备释放后再次使用时抛出异常
  private alive(): void {
    if (this.disposed) throw new Error('设备已释放');
  }

  // 获取图像、创建对象、复制、读回、查询进度：设备释放后抛出异常，设备丢失时抛出 FakeLost
  private working(): void {
    this.alive();
    if (this.isLost) throw new FakeLost('显卡设备丢了');
  }
}

// 假的连接方式：每次连接各建一个 FakeSnapVr 和 FakeSnapGpu，调用记在同一个数组里
export class FakeSnapBackend implements SnapBackend {
  up = true;                                // SteamVR 在不在运行
  probes = 0;                               // running 的调用次数
  connectError: string | null = null;       // 连接时抛出的错误
  hz = 90;                                  // 新连接的头显刷新率(Hz)
  // 每次连接时对新建的假对象多做的设置
  prepare: (vr: FakeSnapVr, gpu: FakeSnapGpu) => void = () => {};
  readonly calls: SnapCall[] = [];          // 各次连接的调用，按发生的次序
  readonly options: ConnectOptions[] = [];  // 各次连接的选项(含连接失败的)
  readonly links: { vr: FakeSnapVr; gpu: FakeSnapGpu }[] = [];   // 连上的各次连接

  running(): boolean {
    this.probes++;
    return this.up;
  }

  connect(options: ConnectOptions): SnapLink {
    this.options.push(options);
    if (this.connectError !== null) throw new Error(this.connectError);
    const link = { vr: new FakeSnapVr(this.calls), gpu: new FakeSnapGpu(this.calls) };
    link.vr.hz = this.hz;
    this.prepare(link.vr, link.gpu);
    this.links.push(link);
    return link;
  }
}
