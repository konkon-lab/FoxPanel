// 不碰原生库的 SteamVR 和显卡设备的公共部分：每一次调用都记下来，悬浮窗口、纹理的状态放在内存里；
// 设备姿态、按键以及哪个方法出错由外部设定。各组件在此之上加自己用到的方法(steamvr/src/fake.ts、screen-translate/src/fake.ts)。

import type { ActiveSet, Axis, Button, FrameGpu, Handle, OverlayVr, Pose } from './api.ts';
import { IDENTITY, type Mat34 } from './mat.ts';

// 一次调用：哪个对象、方法名、参数
export interface Call {
  on: 'vr' | 'gpu';
  name: string;
  args: readonly unknown[];
}

// 调用记录，和按方法名设的出错
export class Recorder<T> {
  readonly calls: Call[];
  private readonly on: Call['on'];
  private readonly failures = new Map<string, string>();

  constructor(on: Call['on'], calls: Call[]) {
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

  // 记录一次调用；若该方法已设定为出错则抛出异常
  protected note(name: keyof T & string, ...args: unknown[]): void {
    this.calls.push({ on: this.on, name, args });
    const message = this.failures.get(name);
    if (message !== undefined) throw new Error(message);
  }
}

const NO_DEVICE = 0xffffffff;   // k_unTrackedDeviceIndexInvalid：这只手没有设备
const DEFAULT_METERS = 1;       // 悬浮窗口没设过宽度时的宽度(米)

// 一个悬浮窗口的状态
export interface FakeOverlay {
  handle: Handle;
  key: string;
  name: string;
  visible: boolean;
  meters: number;       // 宽度(米)
  sort: number;         // 排序
  pose: Mat34;          // 最近一次放置时传入的矩阵：绝对位置，附着于设备时为相对该设备的变换
  device: number | null;   // 跟着哪个设备(设备序号)；null = 绝对位置
  premultiplied: boolean;   // 贴的纹理按预乘透明度画
  image: { width: number; height: number; rgba: Uint8Array } | null;   // 贴的图像，没贴过是 null
  texture: unknown;     // 贴的纹理，没贴过是 null
  bounds: [number, number, number, number] | null;   // 所显示的纹理范围(左、上、右、下的比例)；未设置时为 null
  destroyed: boolean;
}

export class FakeOverlayVr<T extends OverlayVr> extends Recorder<T> implements OverlayVr {
  hz = 90;                  // refreshRate 的返回值(Hz)
  imageError = 0;           // setPixels 的返回值
  textureError = 0;         // setTexture 的返回值
  priority = 0;             // 最近一次激活的各动作集中最高的优先级
  closed = false;           // 已调用 shutdown
  // 键在这里面的悬浮窗口，显示和隐藏都不成功
  readonly stuck = new Set<string>();
  // 已被其他程序占用的键：以这些键创建悬浮窗口时抛出异常
  readonly taken = new Set<string>();
  // 接管过的键(创建时该键已被此处创建且未成功销毁的悬浮窗口占用)，按顺序
  readonly adopted: string[] = [];
  // 建过的全部悬浮窗口(含已销毁的)，按次序
  readonly overlays: FakeOverlay[] = [];
  protected readonly live = new Map<Handle, FakeOverlay>();
  protected readonly devices = new Map<number, Mat34>();    // 设备序号 → 姿态；没有的是无效
  protected readonly stale = new Set<number>();             // 姿态无效但矩阵留着的设备
  private active: string[] = [];                            // 最近一次激活的各动作集的名字

  private next = 1;                                         // 下一个句柄
  private readonly ids = new Map<string, number>();         // 「种类 名字」→ 动作集、动作、输入源的句柄
  private readonly names = new Map<Handle, string>();       // 动作集、动作、输入源的句柄 → 名字
  private readonly roles = new Map<number, number>();       // 哪只手 → 设备序号
  private readonly wanted = new Map<string, boolean>();     // 「动作名 输入源名」→ 按没按着
  private readonly latched = new Map<string, Button>();     // 最近一次 activate 时各按键的状态
  private readonly sticks = new Map<string, Axis>();        // 「动作名 输入源名」→ 二维动作的值；不存在的为 (0, 0)
  private queue: number[] = [];                             // 待取的事件类型

  // calls：调用记到哪里；和假的显卡设备给同一个数组时两边的调用按发生的次序排在一起
  constructor(calls: Call[] = []) {
    super('vr', calls);
  }

  // ---------- 外部设定的输入 ----------

  // 设备的姿态；null = 姿态无效。0 号是头显
  setPose(index: number, mat: Mat34 | null): void {
    this.stale.delete(index);
    if (mat) this.devices.set(index, mat);
    else this.devices.delete(index);
  }

  // 设备姿态变为无效，矩阵保留最近一次设定的值(SteamVR 丢失追踪时返回的即为旧矩阵)
  losePose(index: number): void {
    this.stale.add(index);
  }

  // 一只手(ROLE_LEFT / ROLE_RIGHT)的设备序号；null = 没有设备
  setRole(role: number, device: number | null): void {
    if (device === null) this.roles.delete(role);
    else this.roles.set(role, device);
  }

  // 动作 action 在输入源 source 上按下或松开(都写路径，如 '/actions/main/in/OverlayGrab'、'/user/hand/left')；下一次 activate 起生效
  press(action: string, source: string, down: boolean): void {
    this.wanted.set(`${action} ${source}`, down);
  }

  // 二维动作 action 在输入源 source 上的值(均写路径)；仅在其动作集激活期间可读取
  tilt(action: string, source: string, value: Axis): void {
    this.sticks.set(`${action} ${source}`, value);
  }

  // 加入一个事件，由下一次 events 调用取出
  emit(type: number): void {
    this.queue.push(type);
  }

  // 键是 key 的悬浮窗口里最近建的那个
  find(key: string): FakeOverlay | undefined {
    return this.overlays.findLast(o => o.key === key);
  }

  // handle(kind, name) 已分配的句柄；未分配时为 undefined
  id(kind: 'set' | 'action' | 'source', name: string): Handle | undefined {
    return this.ids.get(`${kind} ${name}`);
  }

  // 「动作名 输入源名」：句柄对应的键
  protected keyOf(action: Handle, source: Handle): string {
    return `${this.names.get(action) ?? ''} ${this.names.get(source) ?? ''}`;
  }

  // 「动作名 输入源名」所在的动作集当前是否激活
  private isActive(key: string): boolean {
    return this.active.some(set => key.startsWith(`${set}/`));
  }

  // ---------- OverlayVr ----------

  shutdown(): void {
    this.note('shutdown');
    this.closed = true;
    for (const o of this.live.values()) this.retire(o);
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
    const stale = new Set(this.stale);
    return index => {
      const mat = taken.get(index);
      return mat ? { valid: !stale.has(index), mat } : { valid: false, mat: IDENTITY };
    };
  }

  events(): number[] {
    this.note('events');
    return this.queue.splice(0);
  }

  overlay(key: string, name: string): Handle {
    this.note('overlay', key, name);
    if (this.taken.has(key)) throw new Error(`创建悬浮窗口 ${key} 失败 17`);
    for (const o of this.live.values()) {
      if (o.key !== key) continue;
      this.adopted.push(key);
      o.visible = false;
      return o.handle;
    }
    const o: FakeOverlay = {
      handle: this.next++, key, name, visible: false, meters: DEFAULT_METERS, sort: 0, pose: IDENTITY, device: null, premultiplied: false, image: null, texture: null, bounds: null, destroyed: false,
    };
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
    this.change(h, { meters });
  }

  setSortOrder(h: Handle, order: number): void {
    this.note('setSortOrder', h, order);
    this.change(h, { sort: order });
  }

  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number {
    this.note('setPixels', h, rgba, width, height);
    if (this.imageError === 0) this.change(h, { image: { width, height, rgba } });
    return this.imageError;
  }

  setTexture(h: Handle, texture: unknown): number {
    this.note('setTexture', h, texture);
    if (this.textureError === 0) this.change(h, { texture });
    return this.textureError;
  }

  setPremultiplied(h: Handle): void {
    this.note('setPremultiplied', h);
    this.change(h, { premultiplied: true });
  }

  place(h: Handle, mat: Mat34): void {
    this.note('place', h, mat);
    this.change(h, { pose: mat, device: null });
  }

  placeOn(h: Handle, device: number, mat: Mat34): void {
    this.note('placeOn', h, device, mat);
    this.change(h, { pose: mat, device });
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

  // 激活 sets 中的各动作集：其余动作集里的动作视为未按下
  activate(...sets: readonly ActiveSet[]): void {
    this.note('activate', ...sets);
    this.priority = Math.max(...sets.map(s => s.priority));
    this.active = sets.map(s => this.names.get(s.set) ?? '');
    for (const [key, want] of this.wanted) {
      const down = want && this.isActive(key);
      this.latched.set(key, { down, changed: down !== (this.latched.get(key)?.down ?? false) });
    }
  }

  button(action: Handle, source: Handle): Button {
    this.note('button', action, source);
    const b = this.latched.get(this.keyOf(action, source));
    return b ? { ...b } : { down: false, changed: false };
  }

  vector(action: Handle, source: Handle): Axis {
    this.note('vector', action, source);
    const key = this.keyOf(action, source);
    return (this.isActive(key) ? this.sticks.get(key) : undefined) ?? { x: 0, y: 0 };
  }

  // 修改一个悬浮窗口的状态；已销毁或不存在时忽略
  protected change(h: Handle, patch: Partial<FakeOverlay>): void {
    const o = this.live.get(h);
    if (o) Object.assign(o, patch);
  }

  // 显示或隐藏一个悬浮窗口；返回成没成功
  private setVisible(h: Handle, on: boolean): boolean {
    const o = this.live.get(h);
    if (!o || this.stuck.has(o.key)) return false;
    o.visible = on;
    return true;
  }

  // 销毁一个悬浮窗口
  private retire(o: FakeOverlay): void {
    o.visible = false;
    o.destroyed = true;
    this.live.delete(o.handle);
  }
}

// 显卡设备的对象：进度查询、常驻纹理、打开的共享纹理
export type FakeGpuObject =
  | { kind: 'query'; id: number; released: boolean }
  | { kind: 'texture'; id: number; released: boolean; width: number; height: number; frames: bigint[] }   // frames：复制进来的各帧的句柄，按次序
  | { kind: 'source'; id: number; released: boolean; handle: bigint };

export abstract class FakeFrameGpu<T extends FrameGpu> extends Recorder<T> implements FrameGpu {
  busy = false;                             // 为真时提交了的复制一直没完成
  disposed = false;
  readonly objects: FakeGpuObject[] = [];   // 创建过的全部对象(含已释放的)，按顺序
  readonly closed: bigint[] = [];           // 已关闭的共享纹理句柄，按顺序

  constructor(calls: Call[] = []) {
    super('gpu', calls);
  }

  // 设备丢失时抛出的错误；未丢失时为 null
  protected abstract missing(): Error | null;

  // 尚未释放的对象
  live(): FakeGpuObject[] {
    return this.objects.filter(o => !o.released);
  }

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
    if (this.closed.includes(handle)) throw new Error(`共享纹理句柄 ${handle} 已关闭`);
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
    if (!o) throw new Error('释放的对象不是由此处创建的');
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

  // 创建对象、复制、查询进度：设备释放后、设备丢失时抛出异常
  protected working(): void {
    this.alive();
    const lost = this.missing();
    if (lost) throw lost;
  }

  private add(o: FakeGpuObject): FakeGpuObject {
    this.objects.push(o);
    return o;
  }

  // obj 是这里建的对象时取出它
  private own(obj: unknown): FakeGpuObject | undefined {
    return this.objects.find(o => o === obj);
  }

  // 设备释放后再次使用时抛出异常
  private alive(): void {
    if (this.disposed) throw new Error('设备已释放');
  }
}
