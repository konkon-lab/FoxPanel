// 组件进程一侧的 ctx.xr：取用和放掉经宿主转给 VR 运行时；运行时交来的共享内存段(xr-channel.ts)在这里映射，
// 等快照事件、读快照和事件队列、写期望状态和一次性指令、按时写心跳。原生部分(映射、事件、等待)经注入项，测试换成不碰原生库的。
// 眼睛图像各在一段单独的共享内存里，句柄随结果到：结果一到这个句柄就归本进程，读出像素后关掉；没人等的、不合格的直接关掉。
// 把手放掉(或用着的段读不了)后段还留着，接着读事件队列、关掉迟到的图像段，到运行时回话(xrReleased)或运行时停下(xrDown)为止；
// 回话一直没到时过 RETIRE_MS 关掉并记一行 warn。段读不了的把手收尾完后自动重新取用，接连读不了时隔得越来越久、到 BREAK_MAX 次停下。

import type { LogLevel } from '../shared/public/base.ts';
import type {
  XrActionSet, XrBox, XrEvent, XrEye, XrEyeImage, XrFrame, XrHand, XrHandle, XrHit, XrLayer, XrOptions, XrRoom, XrService, XrSession, XrSpace, XrVec3,
} from '../shared/public/xr.ts';
import { beat, checkHeader, COMMANDS_BYTES, DESIRED_MAX, EVENTS_BYTES, Ring, Slot, SNAPSHOT_MAX, type Layout, type Memory } from '../shared/xr-channel.ts';
import {
  BadMessage, decodeCommand, decodeDesired, decodeFrame, decodeIncoming, encodeCommand, encodeDesired, EYE_BYTES_MAX, IMAGES_MAX,
  type EyeSection, type XrCommand, type XrDesired, type XrIncoming, type XrResult,
} from '../shared/xr-codec.ts';
import { SPACES } from '../shared/xr-codes.ts';
import type { Rows } from '../shared/xr-memory.ts';
import type { XrRequest, XrToProcess } from '../shared/xr-thread.ts';
import { FaultWindow } from '../shared/fault-window.ts';
import { errorText } from '../shared/util.ts';

export const BEAT_MS = 500;            // 心跳的间隔(毫秒)
export const WAIT_MS = 1000;           // 一次等待最多这么久(毫秒)，到时再等
export const ASK_MS = 5000;            // 等结果的指令(求交、游玩空间、写入、眼睛图像)最多等这么久(毫秒)，到时回空
// 把手放掉后段留到运行时回话；回话一直没到时过这么久(毫秒)关掉段并记一行 warn。只是兜底：远大于运行时读回一张图的时限
// (等 GPU 2 秒、拷贝 2 秒)，到这时运行时不会再往这一段交图像
export const RETIRE_MS = 30_000;
export const REACQUIRE_MS = 1000;      // 用着的段读不了、收尾完之后，等这么久(毫秒)乘以 BREAK_WINDOW_MS 里读不了的次数再重新取用
export const BREAK_WINDOW_MS = 60_000; // 段接连读不了按这段时间(毫秒)里的次数算
export const BREAK_MAX = 3;            // BREAK_WINDOW_MS 里读不了达到这么多次就不再重新取用
const NO_LEASE = 0;                    // 没有取用着(取用编号从 1 起)
const PIXEL_BYTES = 4;

// 映射着的段：读写之外还能解除映射并关掉句柄
export interface XrSegment extends Memory {
  close(): void;
}

// 原生能力：映射复制进来的段、建事件、Set 事件、关句柄、在线程池里等几个事件之一(返回有信号的序号，超时或出错为 -1)、
// 只读地读出一段图像的各行像素(成功或失败都关掉句柄，失败时抛出)
export interface XrNative {
  open(mapping: bigint, size: number): XrSegment;
  createEvent(): bigint;
  setEvent(handle: bigint): boolean;
  closeHandle(handle: bigint): boolean;
  waitAny(handles: readonly bigint[], ms: number): Promise<number>;
  readRows(handle: bigint, shape: Rows, into: Uint8Array): void;
}

// 注入项：原生能力(第一次用到时加载)、发给宿主、记日志、调组件的回调(出错只记日志)、时钟和计时器
export interface XrHostDeps {
  native(): Promise<XrNative>;
  post(m: XrRequest): void;
  log(component: string, text: string, level: LogLevel): void;
  guard(component: string, what: string, fn: () => unknown): void;
  now(): number;
  wall(): number;                                  // 墙上时间(毫秒，performance.timeOrigin + performance.now())：运行时停了时交给组件的快照用
  every(ms: number, fn: () => void): () => void;
  after(ms: number, fn: () => void): () => void;   // 过 ms 毫秒调 fn 一次；返回取消函数
  delay(ms: number): Promise<void>;
}

// 组件卸载时放掉：Owned 的 hold(见 owned.ts)
export interface XrOwner {
  readonly released: boolean;   // 组件已卸载
  hold(fn: () => unknown): { forget(): void };
}

// 原生实现(xr-memory.ts，经 koffi 调 kernel32)
export async function loadNative(): Promise<XrNative> {
  const m = await import('../shared/xr-memory.ts');
  return {
    open: (mapping, size) => m.MappedMemory.open(mapping, size),
    createEvent: m.createEvent,
    setEvent: m.setEvent,
    closeHandle: m.closeHandle,
    waitAny: m.waitAny,
    readRows: m.readRows,
  };
}

// 每个像素的第 1、3 个字节对调(BGRA 换成 RGBA)；pixels 是新分配的、长度为 4 的倍数
function swapRedBlue(pixels: Uint8Array): void {
  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / PIXEL_BYTES);
  for (let i = 0; i < words.length; i++) {
    const v = words[i] ?? 0;
    words[i] = (v & 0xff00ff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff);
  }
}

// 取用的选项收窄成完整的一份(经结构化克隆交给宿主)；空间不认识时抛出
function normalize(options: XrOptions | undefined): Required<XrOptions> {
  const raw: unknown = options?.spaces ?? ['standing'];
  if (!Array.isArray(raw)) throw new TypeError('xr: spaces 不是数组');
  const spaces = SPACES.filter(s => (raw as unknown[]).includes(s));
  if (spaces.length !== new Set<unknown>(raw).size) throw new TypeError('xr: spaces 里有不认识的空间');
  return { spaces, frames: options?.frames !== false, eyes: options?.eyes === true };
}

// 本地先按运行时的规则读一遍，不合格时抛给调用的组件
function checked<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    throw new TypeError(`xr: ${e instanceof BadMessage ? e.message : errorText(e)}`);
  }
}

// 等结果的一条指令：kind 是结果的种类，done 收结果(段换了、放掉时收 null)
interface Waiting {
  kind: XrResult['kind'];
  done(result: XrResult | null): void;
}

// 一段共享内存的一次使用：运行时交来一次段就有一个，换段、放掉时停下
class Link {
  private readonly mem: XrSegment;
  private readonly snapshot: Slot;
  private readonly desired: Slot;
  private readonly events: Ring;
  private readonly commands: Ring;
  private readonly at: Layout;
  private readonly native: XrNative;
  private readonly deps: XrHostDeps;
  private readonly client: Client;
  private readonly event: bigint;      // 快照事件(运行时 Set)
  private readonly exit: bigint;       // 退出事件(自己 Set，叫醒等待)
  private readonly frameBuf = { bytes: new Uint8Array(4096) };
  private readonly eventBuf = { bytes: new Uint8Array(1024) };
  private readonly waiting = new Map<number, Waiting>();
  private nextRequest = 0;
  private lastSeq = 0;
  private stopBeat: () => void = () => undefined;
  private waitFailed = false;
  private full = false;                // 指令队列满着(记过 warn)
  private retired = false;             // 把手放掉了：只读事件队列、关掉交来的图像段
  stopping = false;

  constructor(client: Client, native: XrNative, deps: XrHostDeps, mem: XrSegment, at: Layout, event: bigint) {
    this.client = client;
    this.native = native;
    this.deps = deps;
    this.mem = mem;
    this.at = at;
    this.event = event;
    this.snapshot = new Slot(mem, at.snapshot, SNAPSHOT_MAX);
    this.desired = new Slot(mem, at.desired, DESIRED_MAX);
    this.events = new Ring(mem, at.events, EVENTS_BYTES);
    this.commands = new Ring(mem, at.commands, COMMANDS_BYTES);
    this.exit = native.createEvent();
  }

  // 开始：写一次心跳、起心跳计时器和等待循环
  start(): void {
    const tick = (): void => beat(this.mem, this.at, this.deps.now());
    tick();
    this.stopBeat = this.deps.every(BEAT_MS, tick);
    void this.run();
  }

  // 写一份期望状态
  writeDesired(bytes: Uint8Array): void {
    this.desired.put(bytes);
  }

  // 写一条指令；队列满了时丢掉这一条并返回 false，满着的这一段只记一行 warn
  push(bytes: Uint8Array, kind: string): boolean {
    if (this.offer(bytes)) return true;
    if (!this.full) this.client.warn(`vr: command queue full, ${kind} dropped`);
    this.full = true;
    return false;
  }

  // 试着写一条指令(写不下时由调用方留着再写)；返回写进去没有
  offer(bytes: Uint8Array): boolean {
    if (!this.commands.push(bytes)) return false;
    this.full = false;
    return true;
  }

  // 发一条等结果的指令(make 拿到请求号)；写不进去时收 null，ASK_MS 内没有结果时收 null
  ask(kind: XrResult['kind'], make: (request: number) => Uint8Array, done: (result: XrResult | null) => void): void {
    const request = this.nextRequest = (this.nextRequest + 1) >>> 0 || 1;
    if (!this.push(make(request), kind)) {
      done(null);
      return;
    }
    const entry: Waiting = {
      kind,
      done: result => {
        cancel();
        done(result);
      },
    };
    const cancel = this.deps.after(ASK_MS, () => {
      if (this.waiting.get(request) !== entry) return;
      this.waiting.delete(request);
      done(null);
    });
    this.waiting.set(request, entry);
  }

  // 等着结果的都收 null
  private dropWaiting(): void {
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const w of waiting) w.done(null);
  }

  // 把手放掉了：停心跳，等着结果的都收 null；等待循环照常转，只读事件队列、关掉交来的图像段，直到 stop
  retire(): void {
    if (this.stopping || this.retired) return;
    this.retired = true;
    this.stopBeat();
    this.dropWaiting();
  }

  // 停下：叫醒等待循环(循环退出时关掉事件队列里剩下的图像段，再关掉段和句柄)，等着结果的都收 null
  stop(): void {
    if (this.stopping) return;
    this.stopping = true;
    this.stopBeat();
    this.native.setEvent(this.exit);
    this.dropWaiting();
  }

  // 等待循环：快照事件有信号时读快照和事件；超时时只读事件；退出事件有信号或停下时收尾。
  // 读的时候出错：记一行 warn，把手停用这一段并按放掉收尾(见 Client.broken)
  private async run(): Promise<void> {
    try {
      while (!this.stopping) {
        const started = this.deps.now();
        let r = -1;
        try {
          r = await this.native.waitAny([this.event, this.exit], WAIT_MS);
        } catch (e) {
          this.warnWait(errorText(e));
        }
        if (this.stopping) break;
        if (r === -1 && this.deps.now() - started < WAIT_MS / 2) {
          this.warnWait('wait returned early');
          await this.deps.delay(WAIT_MS);
          if (this.stopping) break;
        }
        try {
          this.pump(r === 0);
        } catch (e) {
          // 已经在收尾的段读不了时没有能关的图像段，照旧等运行时回话
          if (this.retired) continue;
          this.client.warn(`vr: channel failed: ${errorText(e)}`);
          this.client.broken(this);
        }
      }
    } finally {
      try {
        this.sweep();
      } catch { /* 段读不了：里面的图像段随进程退出关掉 */ }
      this.mem.close();
      this.native.closeHandle(this.event);
      this.native.closeHandle(this.exit);
    }
  }

  // 读完事件队列，交来的图像段都关掉(没人等它们)
  private sweep(): void {
    this.events.drain(this.eventBuf, record => {
      let item: XrIncoming | null = null;
      try {
        item = decodeIncoming(record);
      } catch { /* 读不出的一条里没有能关的句柄 */ }
      if (item?.kind === 'eye' && item.eye) this.discard(item.eye);
    });
  }

  // 关掉一段不用的图像
  private discard(s: EyeSection): void {
    if (s.handle > 0n) this.native.closeHandle(s.handle);
  }

  // 等待出错只记一行
  private warnWait(text: string): void {
    if (this.waitFailed) return;
    this.waitFailed = true;
    this.client.warn(`vr: ${text}`);
  }

  // 读一次：frames 为真时读最新的快照(序号变了才解码；读到一半被改写时再读一次)，再读完事件队列；
  // 读完后交给组件(事件溢出时等着的结果都回空)，再写上次没写下的图像。把手放掉后只关掉交来的图像段
  pump(frames: boolean): void {
    if (this.retired) return this.sweep();
    let frame: XrFrame | null = null;
    if (frames) {
      const seq = this.snapshot.current;
      if (seq !== this.lastSeq) {
        const got = this.snapshot.take(this.frameBuf) ?? this.snapshot.take(this.frameBuf);
        if (got) {
          this.lastSeq = got.seq;
          try {
            frame = decodeFrame(got.data);
          } catch (e) {
            this.client.warn(`vr: bad frame: ${errorText(e)}`);
          }
        }
      }
    }
    const incoming: XrIncoming[] = [];
    const n = this.events.drain(this.eventBuf, record => {
      try {
        const item = decodeIncoming(record);
        if (item) incoming.push(item);
      } catch (e) {
        this.client.warn(`vr: bad event: ${errorText(e)}`);
      }
    });
    if (n < 0) {
      this.client.warn('vr: event queue broken, rest dropped');
      incoming.push({ kind: 'overflow' });
    }
    if (frame) this.client.frameIn(frame);
    for (const item of incoming) {
      if (item.kind === 'hit' || item.kind === 'room' || item.kind === 'commit' || item.kind === 'eye') this.settle(item);
      else {
        if (item.kind === 'overflow') this.dropWaiting();
        this.client.eventIn(item);
      }
    }
    this.client.sendImages();
  }

  // 一条结果交给等着它的指令(种类对不上的不用；没人等的眼睛图像关掉它的段)
  private settle(result: XrResult): void {
    const w = this.waiting.get(result.request);
    if (!w || w.kind !== result.kind) {
      if (result.kind === 'eye' && result.eye) this.discard(result.eye);
      return;
    }
    this.waiting.delete(result.request);
    w.done(result);
  }

  // 读出一块眼睛图像：核对句柄、区域、通道次序、像素的字节数(不超过 EYE_BYTES_MAX)、行距和段的字节数，分配「区域宽 × 高 × 4」字节，只读地映射段、逐行拷出像素(去掉每行多出的字节)，
  // BGRA 的换成 RGBA。段的句柄在这里关掉；不合格、读不出时记一行 warn、为 null
  eyeImage(s: EyeSection): XrEyeImage | null {
    const w = s.box.right - s.box.left;
    const h = s.box.bottom - s.box.top;
    const row = w * PIXEL_BYTES;
    const why = !(s.handle > 0n) ? 'no handle'
      : !(w > 0 && h > 0) ? 'empty box'
        : s.order === null ? 'unknown pixel order'
          : row * h > EYE_BYTES_MAX ? `${w}x${h} pixels are over the limit`
            : s.pitch < row ? `row pitch ${s.pitch} does not hold ${w} pixels`
              : s.bytes !== s.pitch * h ? `${s.bytes} bytes are not ${h} rows of ${s.pitch}` : null;
    if (why !== null) {
      this.discard(s);
      this.client.warn(`vr: eye image dropped: ${why}`);
      return null;
    }
    let rgba: Uint8Array;
    try {
      rgba = new Uint8Array(row * h);
    } catch (e) {
      this.discard(s);
      this.client.warn(`vr: eye image dropped: ${errorText(e)}`);
      return null;
    }
    try {
      this.native.readRows(s.handle, { pitch: s.pitch, row, rows: h }, rgba);
    } catch (e) {
      this.client.warn(`vr: eye image dropped: ${errorText(e)}`);
      return null;
    }
    if (s.order === 'bgra') swapRedBlue(rgba);
    return { eye: s.eye, box: s.box, rgba, width: s.width, height: s.height, frustum: s.frustum, eyeToHead: s.eyeToHead, head: s.head };
  }
}

// 一个组件的把手：组件放掉之前一直有效。向运行时的取用可以不止一次——用着的段读不了时放掉那一次、过一会儿用原来的选项再取用
class Client implements XrHandle {
  private readonly host: XrHost;
  private readonly deps: XrHostDeps;
  readonly component: string;
  lease = NO_LEASE;                    // 现在这一次取用的编号(acquire 时换新的)；两次取用之间为 NO_LEASE
  readonly options: Required<XrOptions>;
  private readonly frameFns = new Set<(frame: XrFrame) => void>();
  private readonly eventFns = new Set<(event: XrEvent) => void>();
  private readonly images = new Map<string, Uint8Array>();     // 上传过的图像(名字 → 编好的指令)：换段后重新上传
  private readonly unsent = new Set<string>();                 // 还没写进当前段的图像名：写不下的下一次醒来再写
  private desired: XrDesired = { layers: [], sets: [] };
  private desiredBytes: Uint8Array = encodeDesired(this.desired);
  private latest: XrFrame | null = null;
  private link: Link | null = null;
  private gen = 0;                     // 交来段、运行时停下的次数：等原生库加载期间又交来新的段或运行时停了时，先交来的不用
  private down = false;                // 收到断开事件后还没有新的快照
  private ended = false;               // 不再取用了(收到 xrFailed，或段接连读不了)：之后交来的段都不用
  private readonly breaks = new FaultWindow(BREAK_WINDOW_MS);   // 段读不了的次数
  private cancelRetry: () => void = () => undefined;   // 取消等着的那一次重新取用
  released = false;
  held: { forget(): void } | null = null;

  constructor(host: XrHost, deps: XrHostDeps, component: string, options: Required<XrOptions>) {
    this.host = host;
    this.deps = deps;
    this.component = component;
    this.options = options;
  }

  // 向运行时取用一次：换一个新的取用编号，选项是把手的选项
  acquire(): void {
    this.lease = this.host.newLease();
    this.deps.post({ t: 'xrAcquire', component: this.component, lease: this.lease, options: this.options });
  }

  get session(): XrSession {
    return this.link && this.latest && !this.down ? this.latest.session : 'off';
  }

  get frame(): XrFrame | null {
    return this.latest;
  }

  onFrame(fn: (frame: XrFrame) => void): () => void {
    this.frameFns.add(fn);
    return () => { this.frameFns.delete(fn); };
  }

  onEvent(fn: (event: XrEvent) => void): () => void {
    this.eventFns.add(fn);
    return () => { this.eventFns.delete(fn); };
  }

  setLayers(layers: readonly XrLayer[]): void {
    this.putDesired({ layers, sets: this.desired.sets });
  }

  setActionSets(sets: readonly XrActionSet[]): void {
    this.putDesired({ layers: this.desired.layers, sets });
  }

  // 期望状态：按运行时的规则读一遍(留读出来的副本)，有段时立即写
  private putDesired(next: XrDesired): void {
    if (this.released) return;
    const bytes = checked(() => encodeDesired(next));
    if (bytes.length > DESIRED_MAX) throw new TypeError(`xr: 期望状态 ${bytes.length} 字节，超过上限 ${DESIRED_MAX}`);
    this.desired = checked(() => decodeDesired(bytes));
    this.desiredBytes = bytes;
    this.link?.writeDesired(bytes);
  }

  // 上传图像：宽高超过 IMAGE_SIDE_MAX、新名字超过 IMAGES_MAX 个时抛出；按名字覆盖，有段时逐张写进指令队列
  image(name: string, width: number, height: number, rgba: Uint8Array): void {
    if (this.released) return;
    const bytes = checked(() => encodeCommand({ kind: 'image', name, width, height, pixels: rgba }));
    const command = checked(() => decodeCommand(bytes));
    if (command.kind !== 'image') return;
    if (!this.images.has(command.name) && this.images.size >= IMAGES_MAX) throw new TypeError(`xr: 图像最多 ${IMAGES_MAX} 张`);
    this.images.set(command.name, bytes);
    this.unsent.add(command.name);
    this.sendImages();
  }

  // 把还没写的图像按先后逐张写进指令队列；写不下的留到下一次醒来再写
  sendImages(): void {
    const { link } = this;
    if (!link) return;
    for (const name of this.unsent) {
      const bytes = this.images.get(name);
      if (bytes && !link.offer(bytes)) return;
      this.unsent.delete(name);
    }
  }

  pulse(hand: XrHand, action: string, seconds: number, strength: number): void {
    this.tell({ kind: 'pulse', hand, action, seconds, strength });
  }

  bindings(set: string): void {
    this.tell({ kind: 'bindings', set });
  }

  preview(room: XrRoom): void {
    this.tell({ kind: 'preview', room });
  }

  revert(): void {
    this.tell({ kind: 'revert' });
  }

  hit(layer: string, source: XrVec3, dir: XrVec3, space: XrSpace): Promise<XrHit | null> {
    return this.ask('hit', request => ({ kind: 'hit', request, layer, source, dir, space }), r => (r.kind === 'hit' ? r.hit : null), null);
  }

  room(): Promise<XrRoom | null> {
    return this.ask('room', request => ({ kind: 'room', request }), r => (r.kind === 'room' ? r.room : null), null);
  }

  commit(): Promise<boolean> {
    return this.ask('commit', request => ({ kind: 'commit', request }), r => r.kind === 'commit' && r.ok, false);
  }

  eye(eye: XrEye, box: XrBox, space: XrSpace): Promise<XrEyeImage | null> {
    if (!this.options.eyes) return Promise.resolve(null);
    return this.ask('eye', request => ({ kind: 'eye', request, eye, box, space }), (r, link) => (r.kind === 'eye' && r.eye ? link.eyeImage(r.eye) : null), null);
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.cancelRetry();
    this.held?.forget();
    this.host.forget(this);
    if (this.lease !== NO_LEASE) this.deps.post({ t: 'xrRelease', component: this.component, lease: this.lease });
    if (this.link) this.host.retire(this, this.lease, this.link);
    this.link = null;
    this.latest = null;
    this.frameFns.clear();
    this.eventFns.clear();
  }

  // 不等结果的指令：本地先读一遍，有段时写进队列
  private tell(command: XrCommand): void {
    if (this.released) return;
    const bytes = checked(() => encodeCommand(command));
    checked(() => decodeCommand(bytes));
    this.send(bytes, command.kind);
  }

  private send(bytes: Uint8Array, kind: string): void {
    this.link?.push(bytes, kind);
  }

  // 等结果的指令：本地先读一遍，不合格时拒绝；没有段、放掉了时收 empty；结果经 pick 换成给组件的值
  private ask<T>(kind: XrResult['kind'], make: (request: number) => XrCommand, pick: (r: XrResult, link: Link) => T, empty: T): Promise<T> {
    if (this.released) return Promise.resolve(empty);
    try {
      checked(() => decodeCommand(encodeCommand(make(0))));
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new TypeError(String(e)));
    }
    const link = this.link;
    if (!link) return Promise.resolve(empty);
    return new Promise(resolve => {
      link.ask(kind, request => encodeCommand(make(request)), r => {
        try {
          resolve(r ? pick(r, link) : empty);
        } catch (e) {
          this.warn(`vr: bad ${kind} result: ${errorText(e)}`);
          resolve(empty);
        }
      });
    });
  }

  // 用着的段读不了了：这一次取用和放掉一样收尾——告诉运行时放掉(它不再往这一段交图像)，段留到它回话；
  // 组件拿到一份没连着的快照和断开事件。收尾完了自动重新取用(见 retry)，把手照旧有效，期望状态和图像留着、交来新段时重写。
  // BREAK_WINDOW_MS 里读不了 BREAK_MAX 次时不再取用，记一行 error，把手之后一直是 off
  broken(link: Link): void {
    if (this.link !== link) return link.stop();
    this.link = null;
    this.gen++;
    const lease = this.lease;
    this.lease = NO_LEASE;
    this.deps.post({ t: 'xrRelease', component: this.component, lease });
    const times = this.breaks.add(this.deps.now());
    const again = times < BREAK_MAX;
    if (!again) {
      this.ended = true;
      this.deps.log(this.component, `vr: channel failed ${BREAK_MAX} times in ${BREAK_WINDOW_MS / 1000} s, not acquiring again`, 'error');
    }
    this.host.retire(this, lease, link, again ? () => this.retry(times) : undefined);
    this.offline();
  }

  // 读不了的段收尾完了：等 REACQUIRE_MS × 时间窗里读不了的次数(times)，再取用
  private retry(times: number): void {
    if (this.released) return;
    this.cancelRetry = this.deps.after(REACQUIRE_MS * times, () => {
      if (!this.released) this.acquire();
    });
  }

  // 最近一帧连着时交给组件一份没连着的快照和断开事件
  private offline(): void {
    const latest = this.latest;
    if (!latest || latest.session === 'off') return;
    const was = !this.down;
    this.frameIn({
      seq: 0, time: this.deps.wall(), hz: 0, session: 'off', headset: '', dashboard: false,
      poses: {}, controllers: { left: null, right: null }, actions: {}, layers: {},
    });
    if (was) this.eventIn({ kind: 'disconnected' });
  }

  warn(text: string): void {
    this.deps.log(this.component, text, 'warn');
  }

  frameIn(frame: XrFrame): void {
    this.latest = frame;
    this.down = false;
    for (const fn of [...this.frameFns]) this.deps.guard(this.component, 'xr frame', () => fn(frame));
  }

  // 运行时的事件；断开事件之后 session 为 off，直到下一份快照
  eventIn(event: XrEvent): void {
    if (event.kind === 'disconnected') this.down = true;
    for (const fn of [...this.eventFns]) this.deps.guard(this.component, 'xr event', () => fn(event));
  }

  // 这次取用结束了(xrFailed)：停下用着的段，等着结果的收 null，session 为 off；之后交来的段不用
  fail(): void {
    this.ended = true;
    this.gen++;
    this.link?.stop();
    this.link = null;
  }

  // 运行时的线程退出了(xrDown)：停下用着的段，等着结果的收 null；最近一帧连着时交给组件一份没连着的快照和断开事件。
  // 把手照旧有效，期望状态和图像留着，运行时起来后交来新的段时重写
  pause(): void {
    if (this.ended || this.released) return;
    this.gen++;
    this.link?.stop();
    this.link = null;
    this.offline();
  }

  // 运行时交来段(第一次，或运行时重起后再交一次)：换用新段，等着结果的收 null，重写期望状态、重新上传图像
  async linked(m: Extract<XrToProcess, { t: 'xrLink' }>): Promise<void> {
    const gen = ++this.gen;
    const native = await this.deps.native();
    const mapping = BigInt(m.mapping);
    const event = BigInt(m.event);
    if (this.released || this.ended || gen !== this.gen) {
      native.closeHandle(mapping);
      native.closeHandle(event);
      return;
    }
    this.link?.stop();
    this.link = null;
    let mem: XrSegment;
    try {
      mem = native.open(mapping, m.size);
    } catch (e) {
      native.closeHandle(event);
      this.warn(`vr: ${errorText(e)}`);
      return;
    }
    let at: Layout;
    try {
      at = checkHeader(mem);
    } catch (e) {
      mem.close();
      native.closeHandle(event);
      this.warn(`vr: ${errorText(e)}`);
      return;
    }
    let link: Link;
    try {
      link = new Link(this, native, this.deps, mem, at, event);
    } catch (e) {
      mem.close();
      native.closeHandle(event);
      this.warn(`vr: ${errorText(e)}`);
      return;
    }
    this.link = link;
    link.writeDesired(this.desiredBytes);
    for (const name of this.images.keys()) this.unsent.add(name);
    this.sendImages();
    link.start();
  }
}

// 本进程里全部组件的 ctx.xr
export class XrHost {
  private readonly deps: XrHostDeps;
  private readonly clients = new Map<string, Client>();   // 组件 id → 它现在的把手
  private readonly retiring = new Map<string, () => void>();   // 「组件 id 取用编号」→ 停下这个已放掉的把手留着的段
  private nextLease = 0;                                   // 本进程里上一次取用的编号

  constructor(deps: XrHostDeps) {
    this.deps = deps;
  }

  // 组件 component 的 ctx.xr；owner 卸载时释放它的把手。组件已卸载时给出已释放的把手：不取用，也不影响重新加载的组件的把手
  serviceFor(component: string, owner: XrOwner): XrService {
    return {
      acquire: options => {
        const normal = normalize(options);
        const client = new Client(this, this.deps, component, normal);
        if (owner.released) {
          client.released = true;
          return client;
        }
        this.clients.get(component)?.release();
        this.clients.set(component, client);
        client.held = owner.hold(() => client.release());
        client.acquire();
        return client;
      },
    };
  }

  // 一个新的取用编号(本进程里每次加 1)
  newLease(): number {
    return ++this.nextLease;
  }

  // 把手放掉了
  forget(client: Client): void {
    if (this.clients.get(client.component) === client) this.clients.delete(client.component);
  }

  // 把手放掉了(或它的段读不了)，段 link 留着：运行时在处理放掉之前写进事件队列的图像段由它关掉。
  // 运行时回话(xrReleased)或运行时停下(xrDown)时停下这一段；回话过 RETIRE_MS 还没到时记一行 warn 后停下。停下之后调 then
  retire(client: Client, lease: number, link: Link, then?: () => void): void {
    const key = `${client.component} ${lease}`;
    link.retire();
    const end = (): void => {
      cancel();
      this.retiring.delete(key);
      link.stop();
      then?.();
    };
    const cancel = this.deps.after(RETIRE_MS, () => {
      client.warn(`vr: the runtime did not confirm the release in ${RETIRE_MS / 1000} s, closing the channel`);
      end();
    });
    this.retiring.set(key, end);
  }

  // 宿主转来的 xrLink、xrDown、xrFailed、xrReleased；前三种只认组件当前取用的
  receive(m: XrToProcess): void {
    const found = this.clients.get(m.component);
    const client = found?.lease === m.lease ? found : null;
    if (m.t === 'xrReleased' || m.t === 'xrDown') this.retiring.get(`${m.component} ${m.lease}`)?.();
    if (m.t === 'xrReleased') return;
    if (m.t === 'xrDown') {
      client?.pause();
      return;
    }
    if (m.t === 'xrFailed') {
      if (!client) return;
      this.deps.log(m.component, `vr: ${m.reason}`, 'warn');
      client.fail();
      return;
    }
    if (client) {
      client.linked(m).catch((e: unknown) => this.deps.log(m.component, `vr: ${errorText(e)}`, 'warn'));
      return;
    }
    // 不是当前的取用(已经放掉)：关掉复制进来的句柄
    this.deps.native().then(native => {
      native.closeHandle(BigInt(m.mapping));
      native.closeHandle(BigInt(m.event));
    }).catch((e: unknown) => this.deps.log(m.component, `vr: ${errorText(e)}`, 'warn'));
  }
}
