// VR 运行时测试的夹具：假后端、假的共享内存和进程句柄(BufferMemory)、组件那一侧(读快照和事件、写期望状态和指令、心跳)。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { XrFrame } from '@konkon-lab/foxpanel-sdk';
import { beat, BufferMemory, checkHeader, COMMANDS_BYTES, DESIRED_MAX, EVENTS_BYTES, EyeArea, Ring, Slot, SNAPSHOT_MAX, type Layout } from '../src/shared/xr-channel.ts';
import { decodeFrame, decodeIncoming, encodeCommand, encodeDesired, type XrCommand, type XrDesired, type XrIncoming } from '../src/shared/xr-codec.ts';
import type { FromRuntime, XrFragment, XrStart } from '../src/shared/xr-thread.ts';
import type { Ipc, Peer, Segment } from '../src/xr/backend.ts';
import { FakeBackend } from '../src/xr/fake.ts';
import { Runtime } from '../src/xr/runtime.ts';

export const APP_KEY = 'test.app';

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

// 假的共享内存、事件和进程
export class FakeIpc implements Ipc {
  readonly segments = new Map<bigint, BufferMemory>();
  readonly signals: bigint[] = [];
  readonly closed: bigint[] = [];
  readonly processes = new Map<number, bigint>();   // pid → 创建时间
  readonly dead = new Set<number>();                // 进程句柄有信号的 pid
  refuse = false;                                   // 复制句柄失败
  refuseAfter = Infinity;                           // 再复制这么多次之后失败
  readonly closedIn: bigint[] = [];                 // 在别的进程里关掉的句柄
  private next = 100n;
  private readonly peers = new Map<bigint, number>();

  segment(size: number): Segment {
    const mem = new BufferMemory(size);
    const handle = this.next++;
    this.segments.set(handle, mem);
    return { mem, handle, close: () => { this.closed.push(handle); } };
  }
  event(): bigint { return this.next++; }
  signal(event: bigint): void { this.signals.push(event); }
  close(handle: bigint): void { this.closed.push(handle); }
  peer(pid: number): Peer | null {
    const created = this.processes.get(pid);
    if (created === undefined) return null;
    const handle = this.next++;
    this.peers.set(handle, pid);
    return { handle, created };
  }
  // 复制进别的进程的句柄是原句柄加 10000
  duplicate(_peer: Peer, handle: bigint): bigint | null {
    if (this.refuse || this.refuseAfter-- <= 0) return null;
    return handle + 10000n;
  }
  closeIn(_peer: Peer, handle: bigint): void { this.closedIn.push(handle); }
  exited(peer: Peer): boolean { return this.dead.has(this.peers.get(peer.handle) ?? -1); }
}

// 组件那一侧
export class Side {
  readonly mem: BufferMemory;
  readonly at: Layout;
  private readonly snapshot: Slot;
  private readonly wish: Slot;
  private readonly events: Ring;
  private readonly commands: Ring;
  readonly eyes: EyeArea | null;
  private readonly buf = { bytes: new Uint8Array(1024) };

  constructor(mem: BufferMemory, eyes: boolean) {
    this.mem = mem;
    this.at = checkHeader(mem, eyes);
    this.snapshot = new Slot(mem, this.at.snapshot, SNAPSHOT_MAX);
    this.wish = new Slot(mem, this.at.desired, DESIRED_MAX);
    this.events = new Ring(mem, this.at.events, EVENTS_BYTES);
    this.commands = new Ring(mem, this.at.commands, COMMANDS_BYTES);
    this.eyes = eyes ? new EyeArea(mem, this.at) : null;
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
  // 组件取用并拿到它那一侧；pid 默认 1000 + 序号，取用编号是序号
  acquire(component: string, options?: Record<string, unknown>, pid?: number): Side;
  // 组件放掉它当前的取用
  release(component: string): void;
  // 推进时间(毫秒)并跑一帧
  frame(ms?: number): void;
  logs(level?: string): string[];
}

let count = 0;

export function rig(fragments: (root: string) => XrFragment[] = () => [], start: Partial<XrStart> = {}): Rig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-runtime-'));
  const backend = new FakeBackend();
  const ipc = new FakeIpc();
  const posts: FromRuntime[] = [];
  const clock = { t: 1000 };
  const runtime = new Runtime({
    appKey: APP_KEY, appDir: dir, dataDir: path.join(dir, 'data'), exe: 'C:/app/app.exe', args: '', dll: '', sim: null, fragments: fragments(dir), ...start,
  }, { backend, ipc, post: m => posts.push(m), now: () => clock.t, timeOrigin: 1_700_000_000_000, pid: 4242 });
  const leases = new Map<string, number>();
  return {
    runtime, backend, ipc, posts, dir, clock,
    acquire(component, options = {}, pid) {
      const lease = ++count;
      leases.set(component, lease);
      pid ??= 1000 + lease;
      ipc.processes.set(pid, 77n);
      runtime.receive({ t: 'acquire', component, lease, pid, created: '77', options });
      const linked = posts.findLast(p => p.t === 'linked' && p.component === component && p.lease === lease);
      if (linked?.t !== 'linked') throw new Error(`${component} 没有 linked`);
      const mem = ipc.segments.get(BigInt(linked.mapping) - 10000n);
      if (!mem) throw new Error('没有段');
      return new Side(mem, linked.eyes);
    },
    release(component) {
      runtime.receive({ t: 'release', component, lease: leases.get(component) ?? 0 });
    },
    frame(ms = 11) {
      clock.t += ms;
      runtime.pace();
      runtime.tick();
    },
    logs(level) {
      return posts.flatMap(p => (p.t === 'log' && (level === undefined || p.level === level) ? [p.text] : []));
    },
  };
}
