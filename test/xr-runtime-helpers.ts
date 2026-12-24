// VR 运行时测试的夹具：假后端、假的共享内存和进程句柄(BufferMemory)、组件那一侧(读快照和事件、写期望状态和指令、心跳)。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { XrFrame } from '@konkon-lab/foxpanel-sdk';
import { beat, checkHeader, COMMANDS_BYTES, DESIRED_MAX, EVENTS_BYTES, Ring, Slot, SNAPSHOT_MAX, type Layout } from '../src/shared/xr-channel.ts';
import { decodeFrame, decodeIncoming, encodeCommand, encodeDesired, type XrCommand, type XrDesired, type XrIncoming } from '../src/shared/xr-codec.ts';
import type { Peer } from '../src/shared/xr-memory.ts';
import type { FromRuntime, XrFragment, XrStart, XrWants } from '../src/shared/xr-thread.ts';
import type { Block, Ipc, Section, Segment } from '../src/xr/backend.ts';
import { EYE_LIMITS, type EyeLimits } from '../src/xr/eyes.ts';
import { FakeBackend, FakeHeap } from '../src/xr/fake.ts';
import { Runtime } from '../src/xr/runtime.ts';
import { BufferMemory } from './buffer-memory.ts';

export const APP_KEY = 'test.app';
export const WANTS: XrWants = { spaces: ['standing'], frames: true, eyes: false };   // 组件没写取用选项时，组件进程发出的选项

// 一个组件包的动作声明
export function writeActions(root: string, name: string, actions: unknown, bindings: Record<string, unknown> = {}): XrFragment {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'vr'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'vr', 'actions.json'), JSON.stringify(actions));
  for (const [type, b] of Object.entries(bindings)) fs.writeFileSync(path.join(dir, 'vr', `bindings_${type}.json`), JSON.stringify(b));
  return { component: name, dir };
}

// 一份最小的动作声明：动作集 /actions/<set>，一个按钮 Click、一个摇杆 Stick、一个振动 Buzz
export function simpleActions(set: string): unknown {
  return {
    action_sets: [{ name: `/actions/${set}`, usage: 'leftright' }],
    actions: [
      { name: `/actions/${set}/in/Click`, type: 'boolean' },
      { name: `/actions/${set}/in/Stick`, type: 'vector2' },
      { name: `/actions/${set}/out/Buzz`, type: 'vibration' },
    ],
    localization: [{ language_tag: 'en_us', [`/actions/${set}`]: set, [`/actions/${set}/in/Click`]: 'Click', '/actions/other/in/X': 'not mine' }],
  };
}

// 句柄指着的东西
type Kernel =
  | { kind: 'segment'; mem: BufferMemory }
  | { kind: 'section'; data: Uint8Array }
  | { kind: 'event' }
  | { kind: 'process'; pid: number };

const SELF = 0;   // 运行时所在进程在句柄表里的编号

// 假的共享内存、事件和进程。每个进程一张句柄表(句柄值全局不重复)：用没开着的句柄、关两次都抛出，
// 测试据此查漏掉没关的和关了两次的句柄
export class FakeIpc implements Ipc {
  readonly heap: FakeHeap;
  readonly signals: bigint[] = [];
  readonly closed: bigint[] = [];                   // 运行时在本进程里关掉的句柄
  readonly closedIn: bigint[] = [];                 // 运行时在别的进程里关掉的句柄
  readonly processes = new Map<number, bigint>();   // pid → 创建时间
  readonly dead = new Set<number>();                // 进程句柄有信号的 pid
  refuse = false;                                   // 把句柄复制进、交给别的进程失败
  refuseAfter = Infinity;                           // 再成功这么多次之后失败
  private next = 100n;
  private readonly tables = new Map<number, Map<bigint, Kernel>>([[SELF, new Map()]]);

  // heap：映射着的内存登记在哪(和假的显卡设备用同一个时两边的内存能互相拷)
  constructor(heap = new FakeHeap()) {
    this.heap = heap;
  }

  private table(pid: number): Map<bigint, Kernel> {
    let t = this.tables.get(pid);
    if (!t) this.tables.set(pid, t = new Map<bigint, Kernel>());
    return t;
  }

  private add(pid: number, object: Kernel): bigint {
    const handle = this.next++;
    this.table(pid).set(handle, object);
    return handle;
  }

  private take(pid: number, handle: bigint): Kernel {
    const t = this.table(pid);
    const object = t.get(handle);
    if (!object) throw new Error(`进程 ${pid} 里句柄 ${handle} 没开着`);
    t.delete(handle);
    return object;
  }

  private pidOf(peer: Peer): number {
    const p = this.table(SELF).get(peer.handle);
    if (p?.kind !== 'process') throw new Error(`${peer.handle} 不是开着的进程句柄`);
    return p.pid;
  }

  private refused(): boolean {
    return this.refuse || this.refuseAfter-- <= 0;
  }

  // ---------- 测试用 ----------

  // 进程 pid(不给时是运行时所在的进程)里开着的句柄
  open(pid = SELF): bigint[] {
    return [...this.table(pid).keys()];
  }

  // 进程 pid 里开着的某一种句柄
  openOf(kind: Kernel['kind'], pid = SELF): bigint[] {
    return [...this.table(pid)].filter(([, o]) => o.kind === kind).map(([h]) => h);
  }

  // 进程 pid 里的句柄 handle 指着的通道段
  memoryOf(pid: number, handle: bigint): BufferMemory {
    const o = this.table(pid).get(handle);
    if (o?.kind !== 'segment') throw new Error(`进程 ${pid} 里 ${handle} 不是开着的通道段`);
    return o.mem;
  }

  // 进程 pid 里的句柄 handle 指着的图像段的内容
  bytesOf(pid: number, handle: bigint): Uint8Array {
    const o = this.table(pid).get(handle);
    if (o?.kind !== 'section') throw new Error(`进程 ${pid} 里 ${handle} 不是开着的图像段`);
    return o.data;
  }

  // 进程 pid 自己关掉句柄
  closeAt(pid: number, handle: bigint): void {
    this.take(pid, handle);
  }

  // ---------- Ipc ----------

  segment(size: number): Segment {
    const mem = new BufferMemory(size);
    const handle = this.add(SELF, { kind: 'segment', mem });
    return { mem, handle, close: () => this.close(handle) };
  }

  section(bytes: number): Section {
    const data = new Uint8Array(bytes);
    const handle = this.add(SELF, { kind: 'section', data });
    const block = this.heap.map(data, false);
    let mapped = true;
    const unmap = (): void => {
      this.heap.unmap(block);
      mapped = false;
    };
    return {
      block,
      detach: () => {
        if (!mapped) throw new Error(`图像段 ${handle} 已经解除映射`);
        unmap();
        return handle;
      },
      close: () => {
        if (!mapped) return;
        unmap();
        this.close(handle);
      },
    };
  }

  copy(into: Block, at: number, from: Block, offset: number, bytes: number): void {
    this.heap.copy(into, at, from, offset, bytes);
  }

  handOver(peer: Peer, handle: bigint): bigint | null {
    const pid = this.pidOf(peer);
    const object = this.take(SELF, handle);
    return this.refused() ? null : this.add(pid, object);
  }

  event(): bigint { return this.add(SELF, { kind: 'event' }); }
  signal(event: bigint): void { this.signals.push(event); }

  close(handle: bigint): void {
    this.take(SELF, handle);
    this.closed.push(handle);
  }

  peer(pid: number): Peer | null {
    const created = this.processes.get(pid);
    if (created === undefined) return null;
    return { handle: this.add(SELF, { kind: 'process', pid }), created };
  }

  duplicate(peer: Peer, handle: bigint): bigint | null {
    const pid = this.pidOf(peer);
    const object = this.table(SELF).get(handle);
    if (!object) throw new Error(`复制了没开着的句柄 ${handle}`);
    return this.refused() ? null : this.add(pid, object);
  }

  closeIn(peer: Peer, handle: bigint): void {
    this.take(this.pidOf(peer), handle);
    this.closedIn.push(handle);
  }

  exited(peer: Peer): boolean { return this.dead.has(this.pidOf(peer)); }
}

// 组件那一侧；pid 是它所在的进程(交给它的图像段在 FakeIpc 的这个进程里)
export class Side {
  readonly mem: BufferMemory;
  readonly pid: number;
  readonly at: Layout;
  private readonly snapshot: Slot;
  private readonly wish: Slot;
  private readonly events: Ring;
  private readonly commands: Ring;
  private readonly buf = { bytes: new Uint8Array(1024) };

  constructor(mem: BufferMemory, pid: number) {
    this.mem = mem;
    this.pid = pid;
    this.at = checkHeader(mem);
    this.snapshot = new Slot(mem, this.at.snapshot, SNAPSHOT_MAX);
    this.wish = new Slot(mem, this.at.desired, DESIRED_MAX);
    this.events = new Ring(mem, this.at.events, EVENTS_BYTES);
    this.commands = new Ring(mem, this.at.commands, COMMANDS_BYTES);
  }

  // 最新的快照；还没有时为 null
  frame(): XrFrame | null {
    const got = this.snapshot.take(this.buf);
    return got ? decodeFrame(got.data) : null;
  }

  // 读完事件队列
  drain(): XrIncoming[] {
    const out: XrIncoming[] = [];
    this.events.drain(this.buf, bytes => {
      const e = decodeIncoming(bytes);
      if (e) out.push(e);
    });
    return out;
  }

  desire(d: Partial<XrDesired>): void {
    this.wish.put(encodeDesired({ layers: [], sets: [], ...d }));
  }

  // 原样写一份期望状态(写坏的用)
  desireRaw(bytes: Uint8Array): void {
    this.wish.put(bytes);
  }

  send(c: XrCommand): boolean {
    return this.commands.push(encodeCommand(c));
  }

  beat(ms: number): void {
    beat(this.mem, this.at, ms);
  }
}

export interface Rig {
  runtime: Runtime;
  backend: FakeBackend;
  ipc: FakeIpc;
  posts: FromRuntime[];
  dir: string;
  clock: { t: number };
  // 组件取用并取得它那一侧；options 里没写的项取自 WANTS，pid 默认 1000 + 序号，取用编号是序号
  acquire(component: string, options?: Partial<XrWants>, pid?: number): Side;
  // 组件放掉它当前的取用
  release(component: string): void;
  // 推进时间(毫秒)并跑一帧
  frame(ms?: number): void;
  // 写过的日志：组件名下的写成「组件: 内容」，运行时自己的只有内容
  logs(level?: string): string[];
}

let count = 0;

// eyeLimits：眼睛图像读回的上限里要改的几项
export function rig(fragments: (root: string) => XrFragment[] = () => [], start: Partial<XrStart> = {}, eyeLimits: Partial<EyeLimits> = {}): Rig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-runtime-'));
  const backend = new FakeBackend();
  const ipc = new FakeIpc(backend.heap);
  const posts: FromRuntime[] = [];
  const clock = { t: 1000 };
  const runtime = new Runtime({
    appKey: APP_KEY, dataDir: path.join(dir, 'data'), exe: 'C:/app/app.exe', args: '', dll: '', sim: null, fragments: fragments(dir), ...start,
  }, { backend, ipc, post: m => posts.push(m), now: () => clock.t, timeOrigin: 1_700_000_000_000, pid: 4242, eyeLimits: { ...EYE_LIMITS, ...eyeLimits } });
  const leases = new Map<string, { lease: number; pid: number }>();   // 组件 → 它最近一次取用
  return {
    runtime, backend, ipc, posts, dir, clock,
    acquire(component, options = {}, pid) {
      const lease = ++count;
      pid ??= 1000 + lease;
      leases.set(component, { lease, pid });
      ipc.processes.set(pid, 77n);
      runtime.receive({ t: 'acquire', component, lease, pid, created: '77', options: { ...WANTS, ...options } });
      const linked = posts.findLast(p => p.t === 'linked' && p.component === component && p.lease === lease);
      if (linked?.t !== 'linked') throw new Error(`${component} 没有 linked`);
      return new Side(ipc.memoryOf(pid, BigInt(linked.mapping)), pid);
    },
    release(component) {
      const taken = leases.get(component);
      if (!taken) throw new Error(`${component} 没有取用过`);
      runtime.receive({ t: 'release', component, ...taken });
    },
    frame(ms = 11) {
      clock.t += ms;
      runtime.pace();
      runtime.tick();
    },
    logs(level) {
      return posts.flatMap(p => (p.t === 'log' && (level === undefined || p.level === level) ? [p.component ? `${p.component}: ${p.text}` : p.text] : []));
    },
  };
}
