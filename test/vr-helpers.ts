// SteamVR 组件测试共用的假对象：面板页面，以及已装配的布局、面板表、会话。会话经 ctx.xr 用真的 VR 运行时(src/xr/runtime.ts)，
// 运行时用假后端(假的 SteamVR 和显卡)和假的共享内存；组件这一侧的把手(XrHandle)直接读写那段内存。时钟手动推进。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type {
  PanelFeed, PanelFrame, PanelInfo, PanelInput, PanelPageState, PanelsCalls, PanelsState, Served, XrActionSet, XrBox, XrEvent, XrEye, XrEyeImage,
  XrFrame, XrHand, XrHandle, XrHit, XrLayer, XrOptions, XrRoom, XrService, XrSession, XrSpace, XrVec3,
} from '@konkon-lab/foxpanel-sdk';
import { DEFAULT_SETTINGS, emptyLayout, type DisplaySettings, type Layout } from '../components/_shared/panels/layout.ts';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import { Control } from '../components/steamvr/src/control.ts';
import { filterPose, type PoseFilter } from '../components/steamvr/src/geometry.ts';
import { PadView } from '../components/steamvr/src/pad-view.ts';
import { ACTIONS, Session, type HitSettings } from '../components/steamvr/src/session.ts';
import { Stage } from '../components/steamvr/src/stage.ts';
import { panelKey } from '../components/steamvr/src/surface.ts';
import type { XrCommand } from '../src/shared/xr-codec.ts';
import { IDENTITY, type Mat34 } from '../src/shared/xr-mat.ts';
import type { FromRuntime } from '../src/shared/xr-thread.ts';
import { FAKE_MODEL, FakeBackend, type Call, type FakeOverlay, type FakeVr } from '../src/xr/fake.ts';
import type { ActiveSet } from '../src/xr/backend.ts';
import { EYE_LIMITS } from '../src/xr/eyes.ts';
import { ROLE_LEFT, ROLE_RIGHT } from '../src/xr/native/structs.ts';
import { PROBE_MS, Runtime } from '../src/xr/runtime.ts';
import { aimPose } from '../src/xr/sim.ts';
import { FakeIpc, Side as Channel } from './xr-runtime-helpers.ts';

export type Side = 'left' | 'right';
export { FAKE_MODEL };

export const near = (a: readonly number[], b: readonly number[], eps = 1e-9): void => {
  assert.equal(a.length, b.length);
  a.forEach((v, i) => assert.ok(Math.abs(v - (b[i] ?? NaN)) < eps, `[${a.join(', ')}] ≠ [${b.join(', ')}]`));
};

// 不带旋转、放在 (x, y, z) 的姿态(朝 -Z 看)
export const at = (x: number, y: number, z: number): Mat34 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
// 绕 Y 转 180°(朝 +Z 看)、放在 (x, y, z)
export const turned = (x: number, y: number, z: number): Mat34 => [-1, 0, 0, x, 0, 1, 0, y, 0, 0, -1, z];
// m 平移 (dx, dy, dz)
export const shifted = (m: Mat34, dx: number, dy: number, dz: number): Mat34 => {
  const r: Mat34 = [...m];
  r[3] += dx;
  r[7] += dy;
  r[11] += dz;
  return r;
};

// 以手动推进的时钟(ms)替代 performance.now
export function fakeClock(t: TestContext): { now: number } {
  const clock = { now: 1000 };
  t.mock.method(performance, 'now', () => clock.now);
  return clock;
}

// 面板目录的一项
export const info = (id: string, patch: Partial<PanelInfo> = {}): PanelInfo => ({
  id, name: id, width: 1400, height: 700, scale: 1, fps: 60, meters: 0.8, minMeters: 0.4, maxMeters: 1.6,
  anchor: 'world', spawn: 'low', glance: false, keep: false, pieces: [], ...patch,
});
// 键盘：1400×700、宽 0.8 米、收起后页面不关；时钟：400×200、宽 0.3 米、出现在正前方
export const KB = info('a.kb', { keep: true });
export const CLOCK = info('a.clock', { width: 400, height: 200, meters: 0.3, minMeters: 0.1, maxMeters: 2, spawn: 'front' });
// 附着在头显上的面板：400×200、宽 0.3 米；手腕上的面板：240×120、宽 0.12 米，附着在左手上、抬手才显示
export const HUD = info('a.hud', { width: 400, height: 200, meters: 0.3, minMeters: 0.1, maxMeters: 1, anchor: 'head' });
export const WRIST = info('a.wrist', { width: 240, height: 120, meters: 0.12, minMeters: 0.08, maxMeters: 0.4, anchor: 'left', glance: true });

// 假的面板页面：send 交一帧(给运行时)，report 模拟宿主上报页面状态；记录指点事件、是否绘制、是否关闭
export class Page implements PanelFeed {
  readonly id: string;
  width: number;                      // 纹理像素；0 = 宿主尚未通知
  height: number;
  state: PanelPageState = 'ready';
  readonly events: string[] = [];     // 指点事件，如 'move 700,350 held'
  readonly inputs: PanelInput[] = [];
  readonly paints: boolean[] = [];    // 各次 setPainting 给的值
  painting = true;                    // 已打开的页面处于绘制状态
  closed = false;
  private readonly sink: (f: PanelFrame) => void;
  private watcher: ((state: PanelPageState, detail?: string) => void) | null = null;

  // sink：交来的帧给谁(运行时)
  constructor(sink: (f: PanelFrame) => void, id = 'a.kb', width = 1400, height = 700) {
    this.sink = sink;
    this.id = id;
    this.width = width;
    this.height = height;
  }

  onFrame(): void {}
  onDrop(): void {}
  onSize(): void {}

  onState(fn: (state: PanelPageState, detail?: string) => void): void {
    this.watcher = fn;
  }

  release(): void {}

  input(e: PanelInput): void {
    this.inputs.push(e);
    if (e.kind === 'move') this.events.push(`move ${e.x},${e.y}${e.held ? ' held' : ''}`);
    else if (e.kind === 'down' || e.kind === 'up') this.events.push(`${e.kind} ${e.x},${e.y}`);
    else this.events.push(e.kind);
  }

  setPainting(on: boolean): void {
    this.paints.push(on);
    this.painting = on;
  }

  setFrameRate(): void {}

  close(): void {
    this.closed = true;
  }

  // 交一帧：帧号 seq，句柄为 1000 + seq
  send(seq: number, width = this.width, height = this.height): void {
    this.sink({ seq, handle: 1000n + BigInt(seq), width, height });
  }

  // 宿主报来页面的状态
  report(state: PanelPageState, detail?: string): void {
    this.state = state;
    this.watcher?.(state, detail);
  }
}

export const APP = 'yanuo.foxpanel';                     // 应用键
export const COMPONENT = 'yanuo.steamvr';                // 显示方的组件 id
// 本组件的一个悬浮层在 SteamVR 里的键
export const layerKey = (key: string): string => `${APP}:${COMPONENT}:${key}`;
export const DOT = { left: layerKey('pointer.left'), right: layerKey('pointer.right') } as const;
export const ACTION = {
  toggle: ACTIONS.toggle, click: ACTIONS.click, grab: ACTIONS.grab, quick1: ACTIONS.quick1, quick2: ACTIONS.quick2, padEnter: ACTIONS.padEnter,
} as const;
export const SOURCE = { left: '/user/hand/left', right: '/user/hand/right' } as const;
export const DEVICE = { left: 1, right: 2 } as const;                 // 两只手的设备序号
export const ROLE = { left: ROLE_LEFT, right: ROLE_RIGHT } as const;
export const TICK = 10;                       // 刷新率 100 Hz 时一帧的毫秒数
export const PROBE = PROBE_MS;                // 运行时探测 SteamVR 的间隔(ms)
export const BLOCK = 0x01ffffff;              // 挡住手柄按键时的输入优先级
export const HEAD = at(0, 1.6, 0);
// 双手初始位于身体两侧、指向身后，不指向任何面板
export const LEFT = turned(-0.2, 1.2, 0.3);
export const RIGHT = turned(0.2, 1.2, 0.3);
// 测试里指针圆点的图像：2 × 2，四个像素各不相同
export const POINTER: Bitmap = { width: 2, height: 2, rgba: Uint8Array.from({ length: 16 }, (_, i) => i * 16) };
const STEAMVR_DIR = path.resolve(import.meta.dirname, '..', 'components', 'steamvr');
export const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'steamvr-test-'));   // 运行时写合成的动作清单和应用清单的地方

// 测试里显示方的设置：默认值，1 号快捷位指向键盘
export const SETTINGS: DisplaySettings = { ...DEFAULT_SETTINGS, quick: ['a.kb', null] };
// 显示方的选项里改几项
export const settingsWith = (options: Partial<DisplaySettings['options']>, rest: Partial<Omit<DisplaySettings, 'options'>> = {}): DisplaySettings => (
  { ...SETTINGS, ...rest, options: { ...SETTINGS.options, ...options } }
);

// 组件这一侧的把手：直接读写运行时给的那段内存(代替 src/component-host/xr.ts)；pump 读快照和事件
export class Handle implements XrHandle {
  private readonly channel: Channel;
  private readonly gone: () => void;   // 放掉时告诉运行时
  private readonly frameFns = new Set<(frame: XrFrame) => void>();
  private readonly eventFns = new Set<(event: XrEvent) => void>();
  private readonly waiting = new Map<number, (hit: XrHit | null) => void>();
  private layers: readonly XrLayer[] = [];
  private sets: readonly XrActionSet[] = [];
  private latest: XrFrame | null = null;
  private seen = -1;                   // 交给组件的最近一帧的序号(off 的帧当作 -2)
  private request = 0;
  released = false;
  private failed = false;
  readonly sent: XrCommand[] = [];     // 写进指令队列的

  constructor(channel: Channel, gone: () => void) {
    this.channel = channel;
    this.gone = gone;
  }

  get session(): XrSession {
    return this.failed ? 'off' : this.latest?.session ?? 'off';
  }

  // 写心跳(时间 ms)
  beat(ms: number): void {
    if (!this.released) this.channel.beat(ms);
  }

  // 收不到 tracking 的快照：session 为 off，不再读快照
  fail(): void {
    this.failed = true;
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
    this.layers = layers;
    this.channel.desire({ layers, sets: this.sets });
  }

  setActionSets(sets: readonly XrActionSet[]): void {
    this.sets = sets;
    this.channel.desire({ layers: this.layers, sets });
  }

  // 最近写的期望状态
  get desired(): { layers: readonly XrLayer[]; sets: readonly XrActionSet[] } {
    return { layers: this.layers, sets: this.sets };
  }

  private send(c: XrCommand): void {
    this.sent.push(c);
    assert.ok(this.channel.send(c), `指令 ${c.kind} 写不进队列`);
  }

  image(name: string, width: number, height: number, rgba: Uint8Array): void {
    this.send({ kind: 'image', name, width, height, pixels: rgba });
  }

  pulse(hand: XrHand, action: string, seconds: number, strength: number): void {
    this.send({ kind: 'pulse', hand, action, seconds, strength });
  }

  hit(layer: string, source: XrVec3, dir: XrVec3, space: XrSpace): Promise<XrHit | null> {
    const request = ++this.request;
    this.send({ kind: 'hit', request, layer, source, dir, space });
    return new Promise(resolve => { this.waiting.set(request, resolve); });
  }

  bindings(set: string): void {
    this.send({ kind: 'bindings', set });
  }

  room(): Promise<XrRoom | null> { return Promise.resolve(null); }
  preview(): void {}
  commit(): Promise<boolean> { return Promise.resolve(false); }
  revert(): void {}
  eye(_eye: XrEye, _box: XrBox, _space: XrSpace): Promise<XrEyeImage | null> { return Promise.resolve(null); }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.gone();
  }

  // 读最新的快照(变了才交给组件)和事件队列
  pump(): void {
    if (this.released || this.failed) return;
    const frame = this.channel.frame();
    const incoming = this.channel.drain();
    const seq = frame ? (frame.session === 'off' ? -2 : frame.seq) : this.seen;
    if (frame && seq !== this.seen) {
      this.seen = seq;
      this.latest = frame;
      for (const fn of [...this.frameFns]) fn(frame);
    }
    for (const item of incoming) {
      if (item.kind === 'hit') {
        this.waiting.get(item.request)?.(item.hit);
        this.waiting.delete(item.request);
      } else if (item.kind !== 'room' && item.kind !== 'commit' && item.kind !== 'eye') {
        for (const fn of [...this.eventFns]) fn(item);
      }
    }
  }
}

// 真的运行时(假后端、假的共享内存)和给组件的 ctx.xr：取用时运行时建段，把手直接读写这段内存。clock 是 performance.now 和运行时共用的时钟
export class Bench {
  readonly backend = new FakeBackend();
  readonly ipc = new FakeIpc(this.backend.heap);
  readonly runtime: Runtime;
  readonly posts: FromRuntime[] = [];    // 运行时发给主线程的
  readonly handles: Handle[] = [];       // 每次取用一个
  readonly acquired: XrOptions[] = [];   // 每次取用时给的选项
  readonly clock: { now: number };
  private lease = 0;

  constructor(clock: { now: number }) {
    this.clock = clock;
    this.runtime = new Runtime({
      appKey: APP, appDir: STEAMVR_DIR, dataDir: DATA_DIR,
      exe: 'C:/app/app.exe', args: '', dll: '', sim: null, fragments: [{ component: COMPONENT, dir: STEAMVR_DIR }],
    }, { backend: this.backend, ipc: this.ipc, post: m => this.posts.push(m), now: () => this.clock.now, timeOrigin: 0, pid: 4242, eyeLimits: EYE_LIMITS });
  }

  readonly xr: XrService = {
    acquire: (options: XrOptions = {}): XrHandle => {
      const lease = ++this.lease;
      this.acquired.push(options);
      this.ipc.processes.set(1000, 77n);
      this.runtime.receive({ t: 'acquire', component: COMPONENT, lease, pid: 1000, created: '77', options });
      const linked = this.posts.findLast(p => p.t === 'linked' && p.lease === lease);
      assert.ok(linked?.t === 'linked', '运行时没有交来段');
      const mem = this.ipc.memoryOf(1000, BigInt(linked.mapping));
      const handle = new Handle(new Channel(mem, 1000), () => this.runtime.receive({ t: 'release', component: COMPONENT, lease, pid: 1000 }));
      this.handles.push(handle);
      handle.pump();
      return handle;
    },
  };

  // 页面交来的帧交给运行时
  frameOf(id: string): (f: PanelFrame) => void {
    return f => this.runtime.receive({ t: 'frame', id, seq: f.seq, handle: String(f.handle), width: f.width, height: f.height });
  }

  // 组件一侧写心跳；运行时没连着时探测一次、连着时跑一帧，再让组件读快照和事件
  step(): void {
    for (const h of this.handles) h.beat(this.clock.now);
    if (this.runtime.live) {
      this.runtime.pace();
      this.runtime.tick();
    } else this.runtime.idle();
    for (const h of this.handles) h.pump();
  }

  // 最近一次取用的把手
  get handle(): Handle {
    const h = this.handles.at(-1);
    assert.ok(h, '没有取用过');
    return h;
  }

  get vr(): FakeVr {
    const vr = this.backend.vr;
    assert.ok(vr, '没有连上过');
    return vr;
  }

  // 运行时的日志
  get logs(): string[] {
    return this.posts.flatMap(p => (p.t === 'log' ? [`${p.level}: ${p.text}`] : []));
  }
}


export interface RigOptions {
  list?: PanelInfo[];           // 面板目录，默认是键盘和时钟
  settings?: DisplaySettings;   // 显示方的设置，默认是 SETTINGS
  hit?: HitSettings;            // 求交的两条退路，默认都关
  everyFrame?: boolean;         // 纹理每个显示帧都交给 SteamVR，默认是
  native?: boolean;             // 附着的面板由运行时贴在设备上，默认是
  follow?: boolean;             // 面板空间跟着游玩空间，默认是
  smooth?: (prev: PoseFilter | null, raw: Mat34, dt: number) => PoseFilter;   // 指尖的滤波，默认不滤(每帧原样采用)
  layout?: Layout;              // 一开始的布局，默认是空的、总开关收起着
  tap?: (feed: PanelFeed) => PanelFeed;   // 打开的页面经其包装后交给面板表
  pointer?: Bitmap | null;      // 指针圆点的图像，默认是 POINTER；null = 没有
  pad?: PanelInfo;              // 手柄输入面板，默认没有(不能使用手柄输入)
}

// 一套真的运行时(假后端)、假的面板页面和组件数据，并在其上装配布局(Control)、面板表(Stage)、会话(Session)
export class Rig {
  readonly bench: Bench;
  readonly logs: string[] = [];          // 组件的日志，带级别的写成 'error: …'
  readonly pages: Page[] = [];           // 开过的面板页面，按次序
  readonly opened: string[] = [];        // 开过页面的面板 id，按次序
  readonly published: PanelsState[] = [];   // 发布的 panels 状态，按次序
  readonly status: string[] = [];        // 上报给状态栏的：'ok 2'、'idle'
  readonly stored: unknown[] = [];       // 存进组件数据的布局，按次序
  list: PanelInfo[];
  changed = 0;                           // 连接状态变化的通知次数
  hz = 100;
  head: Mat34 = HEAD;
  pageSize: Record<string, [number, number]> = {};   // 面板 id → 它的页面报的纹理像素；没写的照面板目录
  prepare: (vr: FakeVr) => void = () => {};   // 每次连接时对新的 FakeVr 多做的设置
  readonly control: Control;
  readonly stage: Stage;
  readonly padView: PadView;
  padPanel: PanelInfo | null;            // 手柄输入面板
  readonly session: Session;
  private impl: Served<PanelsCalls> | null = null;
  private readonly hands: Record<Side, Mat34 | null> = { left: LEFT, right: RIGHT };
  private since = 0;                     // 最近一次连接开始时 calls 的长度
  private readonly t: TestContext;

  constructor(t: TestContext, options: RigOptions = {}) {
    this.t = t;
    this.bench = new Bench(fakeClock(t));
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    this.list = options.list ?? [KB, CLOCK];
    this.bench.backend.setup = vr => {
      this.since = this.calls.length;
      vr.hz = this.hz;
      vr.setPose(0, this.head);
      for (const side of ['left', 'right'] as const) {
        vr.setRole(ROLE[side], DEVICE[side]);
        vr.setTip(DEVICE[side], IDENTITY);
        vr.setPose(DEVICE[side], this.hands[side]);
      }
      this.prepare(vr);
    };
    const log = (text: string, level?: string): void => { this.logs.push(level ? `${level}: ${text}` : text); };
    this.control = new Control({
      serve: calls => {
        this.impl = calls;
        return { active: true, watch: () => () => undefined, used: false, watchUsed: () => () => undefined, publish: state => { this.published.push(state); }, close: () => undefined };
      },
      storage: { set: (key, value) => { this.stored.push(key === 'layout' ? value : [key, value]); return Promise.resolve(); } },
      log,
      display: 'SteamVR',
      settings: options.settings ?? SETTINGS,
      list: () => this.list,
      connected: () => this.session.connected,
      controller: () => this.session.controller,
      pad: () => this.session.padId,
      bindings: () => this.session.openBindings(),
      headset: () => this.session.headset,
      report: (connected, shown) => { this.status.push(connected ? `ok ${shown}` : 'idle'); },
    }, options.layout ?? emptyLayout(true));
    this.padPanel = options.pad ?? null;
    const open = (id: string): PanelFeed => {
      const item = [...this.list, ...(this.padPanel ? [this.padPanel] : [])].find(p => p.id === id);
      const [width, height] = this.pageSize[id] ?? [item?.width ?? 0, item?.height ?? 0];
      const page = new Page(this.bench.frameOf(id), id, width, height);
      this.pages.push(page);
      this.opened.push(id);
      return options.tap ? options.tap(page) : page;
    };
    const everyFrame = options.everyFrame ?? true;
    this.stage = new Stage({ board: this.control, open, log, everyFrame, native: options.native ?? true });
    this.padView = new PadView({ open, log, everyFrame });
    this.session = new Session({
      xr: this.bench.xr, log, stage: this.stage, board: this.control,
      hit: options.hit ?? { check: false, native: false },
      follow: options.follow ?? true,
      smooth: options.smooth ?? ((_, raw) => filterPose(null, raw, 0)),
      changed: () => {
        this.changed++;
        this.control.link();
      },
      pointer: options.pointer === undefined ? POINTER : options.pointer,
      pad: this.padView,
      padPanel: () => this.padPanel,
    });
    this.control.flush();
  }

  get backend(): FakeBackend {
    return this.bench.backend;
  }

  get calls(): Call[] {
    return this.bench.backend.calls;
  }

  get vr(): FakeVr {
    return this.bench.vr;
  }

  // 最近一次取用的把手
  get handle(): Handle {
    return this.bench.handle;
  }

  // 某块面板最近打开的页面
  page(id = 'a.kb'): Page {
    const page = this.pages.findLast(p => p.id === id);
    assert.ok(page, `${id} 没开过页面`);
    return page;
  }

  // 这次连接里一块面板的悬浮窗口(没销毁的)；没有时为 undefined
  overlay(id: string): FakeOverlay | undefined {
    const o = this.bench.backend.vr?.find(layerKey(panelKey(id)));
    return o && !o.destroyed ? o : undefined;
  }

  // 这次连接里一块面板的悬浮窗口
  panel(id = 'a.kb'): FakeOverlay {
    const o = this.overlay(id);
    assert.ok(o, `${id} 没有悬浮窗口`);
    return o;
  }

  dot(side: Side): FakeOverlay {
    const o = this.vr.find(DOT[side]);
    assert.ok(o && !o.destroyed);
    return o;
  }

  // 远程服务 panels 的实现
  get remote(): Served<PanelsCalls> {
    assert.ok(this.impl);
    return this.impl;
  }

  // 最近发布的 panels 状态
  get panels(): PanelsState {
    const state = this.published.at(-1);
    assert.ok(state);
    return state;
  }

  // 最近发布的状态里各块面板的「id 打开 显示」
  views(): string[] {
    return this.panels.panels.map(p => `${p.id} ${p.open} ${p.visible}`);
  }

  // 过 ms 毫秒(时钟和定时器一起走)，不跑帧(组件的心跳照写)；运行时没连着时探测一次
  wait(ms: number): void {
    this.bench.clock.now += ms;
    for (const h of this.bench.handles) h.beat(this.bench.clock.now);
    this.t.mock.timers.tick(ms);
    if (!this.bench.runtime.live) this.bench.step();
  }

  // 过 n 个显示帧
  frame(n = 1): void {
    for (let i = 0; i < n; i++) {
      this.bench.clock.now += TICK;
      this.t.mock.timers.tick(TICK);
      this.bench.step();
    }
  }

  // 等组件发出的求交的结果回来之后的回调做完
  async settle(): Promise<void> {
    for (let i = 0; i < 3; i++) await Promise.resolve();
  }

  // 一只手的姿态；null = 没有这个姿态
  hand(side: Side, mat: Mat34 | null): void {
    this.hands[side] = mat;
    this.bench.backend.vr?.setPose(DEVICE[side], mat);
  }

  // 某块面板的悬浮窗口当前在站立空间里的姿态(附着于设备的面板按该设备当前姿态计算)
  where(id: string): Mat34 {
    const pose = this.vr.where(this.panel(id));
    assert.ok(pose, `${id} 跟着的设备不在`);
    return pose;
  }

  // 一只手指着一块面板纹理上 (x, y) 这个像素的正中；返回手的姿态(在落点正前方 0.3 米，朝向和面板相同)
  aim(side: Side, id: string, x: number, y: number): Mat34 {
    const o = this.panel(id);
    const item = this.list.find(p => p.id === id);
    assert.ok(item);
    const pose = aimPose(this.where(id), o.meters, item.height / item.width, (x + 0.5) / item.width, (y + 0.5) / item.height);
    this.hand(side, pose);
    return pose;
  }

  // 将一只手移至不指向任何面板的位置
  away(side: Side): void {
    this.hand(side, side === 'left' ? LEFT : RIGHT);
  }

  setHead(mat: Mat34): void {
    this.head = mat;
    this.vr.setPose(0, mat);
  }

  press(action: keyof typeof ACTION, side: Side, down: boolean): void {
    this.vr.press(ACTION[action], SOURCE[side], down);
  }

  // 按一下再松开，各占一帧
  tap(action: keyof typeof ACTION, side: Side = 'right'): void {
    this.press(action, side, true);
    this.frame();
    this.press(action, side, false);
    this.frame();
  }

  // 最近一次连接里对 Vr 调用 name 的各次参数
  args(name: string): (readonly unknown[])[] {
    return this.calls.slice(this.since).filter(c => c.on === 'vr' && c.name === name).map(c => c.args);
  }

  // 最近一次连接里对一个悬浮窗口调用 name 的次数
  count(name: 'show' | 'hide' | 'place' | 'placeOn' | 'setWidth' | 'setTexture' | 'intersect' | 'destroy', overlay: FakeOverlay): number {
    return this.args(name).filter(a => a[0] === overlay.handle).length;
  }

  // 每一帧激活动作集 set 时给的优先级，按次序；那一帧没激活它时为 null
  priorities(set = '/actions/main'): (number | null)[] {
    return this.args('activate').map(([sets]) => (sets as readonly ActiveSet[]).find(s => this.vr.nameOf(s.set) === set)?.priority ?? null);
  }
}

// 取用运行时并连上 SteamVR(跑一帧，组件拿到第一份快照)
export function connected(t: TestContext, options: RigOptions = {}): Rig {
  const rig = new Rig(t, options);
  rig.session.start();
  rig.frame();
  return rig;
}

// 连上并用右手的总开关键显示出面板目录里的面板(一帧建一个悬浮层，运行时晚一帧照做)
export function shown(t: TestContext, options: RigOptions = {}): Rig {
  const rig = connected(t, options);
  rig.tap('toggle');
  rig.frame(rig.list.length + 1);
  for (const p of rig.list) assert.equal(rig.panel(p.id).visible, true, p.id);
  return rig;
}
