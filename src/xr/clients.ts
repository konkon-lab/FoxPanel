// 取用了运行时的一个组件：它的一段共享内存和快照事件(复制进它的进程)、读它写的期望状态和指令、写快照和事件、
// 把图像段交给它的进程、查看它的进程是否退出和心跳是否停顿、释放时的清理。
// 共享内存、事件、进程句柄经 Ipc 接口(原生实现在 native.ts 的 nativeIpc，测试用 test/buffer-memory.ts)。

import type { Ipc, Segment } from './backend.ts';
import type { Log } from './log.ts';
import type { XrFrame } from '../shared/public/xr.ts';
import { COMMANDS_BYTES, DESIRED_MAX, EVENTS_BYTES, heartbeatOf, layout, Ring, Slot, SNAPSHOT_MAX, writeHeader, type Layout } from '../shared/xr-channel.ts';
import { BadMessage, decodeCommand, decodeDesired, encodeFrame, encodeIncoming, IMAGES_MAX, type XrCommand, type XrDesired, type XrIncoming } from '../shared/xr-codec.ts';
import type { Peer } from '../shared/xr-memory.ts';
import type { XrWants } from '../shared/xr-thread.ts';

export const HEARTBEAT_MS = 5000;     // 心跳这么久(毫秒)没变就算组件停顿

// 上传的一张图像；version 每换一次就不同
export interface Image {
  width: number;
  height: number;
  rgba: Uint8Array;
  version: number;
}

const EMPTY: XrDesired = { layers: [], sets: [] };
let imageVersion = 0;

export class Client {
  readonly component: string;
  readonly lease: number;                 // 取用编号
  readonly pid: number;
  readonly wants: XrWants;                // 取用的选项；eyes 为真时许它读回眼睛图像
  readonly linked: { mapping: string; event: string; size: number };
  readonly images = new Map<string, Image>();
  desired: XrDesired = EMPTY;
  previewing = false;                     // 预览着游玩空间(还原时要收)
  stalled = false;                        // 停顿着(心跳 HEARTBEAT_MS 没变)：没有悬浮窗口、不激活动作集、不写连着时的快照
  pushed = false;                         // 这一帧往事件队列里写了东西
  private readonly ipc: Ipc;
  private readonly peer: Peer;
  private readonly segment: Segment;
  private readonly event: bigint;
  private readonly at: Layout;
  private readonly snapshot: Slot;
  private readonly wish: Slot;
  private readonly events: Ring;
  private readonly commands: Ring;
  private readonly buf = { bytes: new Uint8Array(4096) };
  private wishSeq = 0;                    // 读过的期望状态的序号
  private badWish = '';                   // 记过的期望状态不合格的原因
  private overflowed = false;             // 事件队列满过，还没补上「事件溢出」
  private beatValue: number;
  private beatAt: number;
  private closed = false;

  private constructor(component: string, lease: number, pid: number, wants: XrWants, ipc: Ipc, peer: Peer, segment: Segment, event: bigint, linked: Client['linked'], now: number) {
    this.component = component;
    this.lease = lease;
    this.pid = pid;
    this.wants = wants;
    this.ipc = ipc;
    this.peer = peer;
    this.segment = segment;
    this.event = event;
    this.linked = linked;
    this.at = layout();
    const mem = segment.mem;
    this.snapshot = new Slot(mem, this.at.snapshot, SNAPSHOT_MAX);
    this.wish = new Slot(mem, this.at.desired, DESIRED_MAX);
    this.events = new Ring(mem, this.at.events, EVENTS_BYTES);
    this.commands = new Ring(mem, this.at.commands, COMMANDS_BYTES);
    this.beatValue = heartbeatOf(mem, this.at);
    this.beatAt = now;
  }

  // 为组件的第 lease 次取用建段和事件并复制进它的进程；created 是主线程给的进程创建时间(十进制)。不成时抛出原因，已建的都放掉
  static open(ipc: Ipc, component: string, lease: number, pid: number, created: string, wants: XrWants, now: number): Client {
    const peer = ipc.peer(pid);
    if (!peer) throw new Error(`cannot open process ${pid}`);
    const undo: (() => void)[] = [() => ipc.close(peer.handle)];
    try {
      let expected: bigint;
      try {
        expected = BigInt(created);
      } catch {
        throw new Error(`bad creation time ${created}`);
      }
      if (peer.created !== expected) throw new Error(`process ${pid} is not the one that asked`);
      const at = layout();
      const segment = ipc.segment(at.size);
      undo.push(() => segment.close());
      writeHeader(segment.mem, at);
      const event = ipc.event();
      undo.push(() => ipc.close(event));
      const mapping = ipc.duplicate(peer, segment.handle);
      if (mapping === null) throw new Error(`cannot hand the channel to process ${pid}`);
      const theirs = ipc.duplicate(peer, event);
      if (theirs === null) {
        ipc.closeIn(peer, mapping);
        throw new Error(`cannot hand the channel to process ${pid}`);
      }
      return new Client(component, lease, pid, wants, ipc, peer, segment, event, { mapping: String(mapping), event: String(theirs), size: at.size }, now);
    } catch (e) {
      for (const fn of undo.reverse()) fn();
      throw e;
    }
  }

  // 把一张图像所在的段交给组件的进程(只读)：handle 是 Section.detach 交出的句柄，成功或失败本进程都不再有它。
  // 返回组件进程里的句柄值；失败时为 null
  handOver(handle: bigint): bigint | null {
    return this.ipc.handOver(this.peer, handle);
  }

  // 关掉交进组件进程、结果却没写进事件队列的图像段句柄(组件不知道有它)
  takeBack(theirs: bigint): void {
    this.ipc.closeIn(this.peer, theirs);
  }

  // 读组件新写的期望状态；有新的一份并且合格时换上，返回 true。不合格的一份不用，原因(和上次不同时)交给 log
  readDesired(log: Log): boolean {
    if (this.wish.current === this.wishSeq) return false;
    const got = this.wish.take(this.buf);
    if (!got || got.seq === this.wishSeq) return false;
    this.wishSeq = got.seq;
    try {
      this.desired = decodeDesired(got.data);
      this.badWish = '';
      return true;
    } catch (e) {
      if (!(e instanceof BadMessage)) throw e;
      if (e.message !== this.badWish) log(this.component, `desired state dropped: ${e.message}`, 'warn');
      this.badWish = e.message;
      return false;
    }
  }

  // 读出组件写来的全部指令，逐条交给 fn；不合格的一条不用并交给 log
  drainCommands(fn: (c: XrCommand) => void, log: Log): void {
    const list: XrCommand[] = [];
    const n = this.commands.drain(this.buf, bytes => {
      try {
        list.push(decodeCommand(bytes));
      } catch (e) {
        if (!(e instanceof BadMessage)) throw e;
        log(this.component, `command dropped: ${e.message}`, 'warn');
      }
    });
    if (n < 0) log(this.component, 'command queue is corrupt, the rest is dropped', 'warn');
    for (const c of list) fn(c);
  }

  // 往事件队列写一条；满了时记下，下一次有空位时先补一条「事件溢出」。返回写进去没有
  push(e: XrIncoming, log: Log): boolean {
    if (!this.flushOverflow()) return false;
    if (this.events.push(encodeIncoming(e))) {
      this.pushed = true;
      return true;
    }
    log(this.component, 'event queue is full', 'warn');
    this.overflowed = true;
    return false;
  }

  // 事件队列满过时补一条「事件溢出」。队列没满过、或已补上时为真；仍放不下时为假
  private flushOverflow(): boolean {
    if (!this.overflowed) return true;
    if (!this.events.push(encodeIncoming({ kind: 'overflow' }))) return false;
    this.overflowed = false;
    this.pushed = true;
    return true;
  }

  // 写一帧快照；放不下时交给 log
  writeFrame(frame: XrFrame, log: Log): void {
    const bytes = encodeFrame(frame);
    if (bytes.length > SNAPSHOT_MAX) {
      log(this.component, `snapshot is ${bytes.length} bytes, too large`, 'warn');
      return;
    }
    this.snapshot.put(bytes);
  }

  // 叫醒组件：frames 为真的每帧都叫，否则只在这一帧写了事件时叫。事件队列满过的先试着补上「事件溢出」
  wake(force: boolean): void {
    this.flushOverflow();
    if (force || this.pushed) this.ipc.signal(this.event);
    this.pushed = false;
  }

  // 存一张上传的图像；超过上限的新名字不存，返回存了没有
  putImage(name: string, width: number, height: number, rgba: Uint8Array): boolean {
    if (!this.images.has(name) && this.images.size >= IMAGES_MAX) return false;
    this.images.set(name, { width, height, rgba, version: ++imageVersion });
    return true;
  }

  // 进程退出了没有(进程句柄有信号)
  exited(): boolean {
    return this.ipc.exited(this.peer);
  }

  // 看一次心跳(now 是运行时的时钟)：值超过 HEARTBEAT_MS 没变时为停顿，变了时结束停顿。返回 stalled 是否改变
  watch(now: number): boolean {
    const v = heartbeatOf(this.segment.mem, this.at);
    if (v !== this.beatValue) {
      this.beatValue = v;
      this.beatAt = now;
    }
    const stalled = now - this.beatAt > HEARTBEAT_MS;
    if (stalled === this.stalled) return false;
    this.stalled = stalled;
    return true;
  }

  // 放掉段、事件、进程句柄；再调不做什么
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.segment.close();
    this.ipc.close(this.event);
    this.ipc.close(this.peer.handle);
  }
}
