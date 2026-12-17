// VR 运行时：取用了的组件、和 SteamVR 的连接(按取用计数：有组件取用时探测和连接，全部放掉 LINGER_MS 后还没人取用时断开)、每帧循环、指令的执行、要哪些页面的帧。
// 每帧：取事件和姿态 → 读各组件的期望状态 → 激活动作集 → 执行指令 → 复制页面的帧 → 按期望状态核对悬浮窗口 → 求交、读回眼睛图像 →
// 写快照和事件、叫醒组件。连着时由 worker.ts 不停地 pace() + tick()；没连时每秒 idle() 一次：判组件死没死、答指令、每 PROBE_MS 探测一次。
// 帧循环里出错(SteamVR 的调用失败、显卡设备丢失)时断开，按探测间隔重连。

import path from 'node:path';
import type { LogLevel, XrActionValue, XrDevice, XrEvent, XrFrame, XrHand, XrLayerState, XrOptions, XrPose, XrRoom, XrSpace } from '@konkon-lab/foxpanel-sdk';
import { HANDS } from '../shared/xr-codes.ts';
import type { XrCommand, XrResult } from '../shared/xr-codec.ts';
import type { FromRuntime, ToRuntime, XrFragment, XrStart, XrWanted } from '../shared/xr-thread.ts';
import { errorText, isObject } from '../shared/util.ts';
import { mergeActions, readFragment, writeMerged, type Fragment, type Merged } from './actions.ts';
import { register, writeAppManifest, type AppSpec } from './app.ts';
import type { Backend, Bitmap, Gpu, Handle, Ipc, Quad, Reading, Vr } from './backend.ts';
import { Client, HEARTBEAT_MS, wantsOf } from './clients.ts';
import { LayerSet, pageId, PageFeed } from './layers.ts';
import { add, applyPoint, invert, isRigid, mul, scale, unit, type Mat34, type Vec3 } from '../shared/xr-mat.ts';
import { EVENT_QUIT, EVENT_ROOM_SETUP, EVENT_STANDING_RESET, MAX_DEVICES, PRIORITY_BLOCK, ROLE_LEFT, ROLE_RIGHT } from './native/structs.ts';
import { forgetSpace, Spaces, type FramePoses } from './spaces.ts';

export const PROBE_MS = 3000;         // 没连上时探测 SteamVR 的间隔(毫秒)
export const CHECK_MS = 250;          // 判组件死没死的间隔(毫秒)
export const EYE_MS = 2000;           // 眼睛图像这么久没读回就按失败回(毫秒)
export const LINGER_MS = 2000;        // 最后一个组件放掉后这么久没人取用才断开(毫秒)
const SYNC_MS = 100;                  // WaitFrameSync 最多等这么久(毫秒)
export const SYNC_FAILS = 30;         // WaitFrameSync 连续出错或超时这么多次后改用计时器定拍
export const SYNC_RETRY_MS = 5000;    // 计时器定拍时隔这么久再试一次 WaitFrameSync(毫秒)；成了就回到它定拍
const TIP_RETRY_MS = 1000;            // 取不到指尖时隔这么久再取(毫秒)
const HZ_MIN = 30;                    // 计时器定拍时刷新率夹在这个范围里(Hz)
const HZ_MAX = 144;

// SteamVR 的事件 → 发给组件的一般事件；追踪空间换了(universe)不看事件，看头显的追踪空间编号(Spaces.switched)
const EVENTS: Readonly<Record<number, XrEvent>> = {
  [EVENT_STANDING_RESET]: { kind: 'standingReset' },
  [EVENT_ROOM_SETUP]: { kind: 'roomSetup' },
};

const NO_POSE: XrPose = { valid: false, mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] };
const NO_VALUE: XrActionValue = { bound: false, down: false, changed: false, x: 0, y: 0, origin: 0 };

export interface RuntimeDeps {
  backend: Backend;
  ipc: Ipc;
  post(m: FromRuntime): void;
  now(): number;                      // 单调时钟(毫秒)
  timeOrigin: number;                 // now() 的 0 是什么时刻(Unix 毫秒)；快照的时间是 timeOrigin + now()
  pid: number;                        // 本进程(认作应用的进程)
}

// 一只手的手柄：设备序号(-1 = 没有)、最近一次取指尖的时间、指尖、模型名、记过的日志
interface HandInfo {
  device: number;
  tipAt: number;
  tip: Mat34 | null;
  model: string;
  noted: string;
}

// 进行中的一次眼睛图像读回
interface EyeRead {
  client: Client;
  request: number;
  eye: 0 | 1;
  box: { left: number; top: number; right: number; bottom: number };
  view: unknown;
  texture: unknown;
  query: unknown;
  reading: Reading;
  width: number;
  height: number;
  until: number;
  frustum: { left: number; right: number; top: number; bottom: number };
  eyeToHead: Mat34;
  head: XrPose;
  bitmap: Bitmap | null;                // 读回的像素；还没读回时为 null
  freed: boolean;                       // 镜像纹理、读回纹理和查询已放掉
}

// 一次连接
interface Link {
  vr: Vr;
  gpu: Gpu;
  spaces: Spaces;
  hz: number;
  headset: string;
  sync: boolean;                       // 用 WaitFrameSync 定拍(连续出错 SYNC_FAILS 次后为假，再试成了为真)
  syncFails: number;                   // WaitFrameSync 连续出错或超时的次数
  syncRetry: number;                   // 计时器定拍时，到这个时刻(deps.now)再试一次 WaitFrameSync
  hands: Record<XrHand, Handle>;
  controllers: Record<XrHand, HandInfo>;
  handles: Map<string, Handle | null>;   // 「种类 名字」→ 动作集、动作的句柄；null = 取不到
  layers: Map<string, LayerSet>;        // 组件 → 它的悬浮窗口
  reads: EyeRead[];
  seq: number;
}

const lower = (s: string): string => s.toLowerCase();

// 安全边界：每块四个角(解码时已核对过块数)
function quadsOf(room: XrRoom): Quad[] {
  return room.bounds.map(q => {
    const c = (i: number): Vec3 => [...(q[i] ?? [0, 0, 0])] as Vec3;
    return [c(0), c(1), c(2), c(3)] as const;
  });
}

// 安全边界的每个角都经变换 m
function moveQuads(quads: readonly Quad[], m: Mat34): Quad[] {
  return quads.map(q => [applyPoint(m, q[0]), applyPoint(m, q[1]), applyPoint(m, q[2]), applyPoint(m, q[3])] as const);
}
// 等结果的指令和它们没有结果时的回复
type Ask = Extract<XrCommand, { kind: 'hit' | 'room' | 'commit' | 'eye' }>;
const isAsk = (cmd: XrCommand): cmd is Ask => cmd.kind === 'hit' || cmd.kind === 'room' || cmd.kind === 'commit' || cmd.kind === 'eye';
function noAnswer(cmd: Ask): XrResult {
  switch (cmd.kind) {
    case 'hit': return { kind: 'hit', request: cmd.request, hit: null };
    case 'room': return { kind: 'room', request: cmd.request, room: null };
    case 'commit': return { kind: 'commit', request: cmd.request, ok: false };
    case 'eye': return { kind: 'eye', request: cmd.request, eye: null };
  }
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

// 收窄一条 XrFragment
function fragmentsOf(v: unknown): XrFragment[] | null {
  if (!Array.isArray(v)) return null;
  const list = v.filter((f: unknown): f is XrFragment => isObject(f) && isText(f['component']) && isText(f['dir']));
  return list.length === v.length ? list : null;
}

// 主线程发来的消息收窄；不认识时为 null
export function toRuntimeOf(raw: unknown): ToRuntime | null {
  if (!isObject(raw)) return null;
  switch (raw['t']) {
    case 'start': {
      const s = raw['start'];
      if (!isObject(s) || !['appKey', 'appDir', 'dataDir', 'exe', 'args', 'dll'].every(k => isText(s[k])) || !(s['sim'] === null || isText(s['sim']))) return null;
      const fragments = fragmentsOf(s['fragments']);
      return fragments ? { t: 'start', start: { ...(s as unknown as XrStart), fragments } } : null;
    }
    case 'acquire':
      return isText(raw['component']) && isCount(raw['lease']) && isCount(raw['pid']) && isText(raw['created'])
        ? { t: 'acquire', component: raw['component'], lease: raw['lease'], pid: raw['pid'], created: raw['created'], options: wantsOf(raw['options']) } : null;
    case 'release':
      return isText(raw['component']) && isCount(raw['lease']) ? { t: 'release', component: raw['component'], lease: raw['lease'] } : null;
    case 'left':
      return isCount(raw['pid']) ? { t: 'left', pid: raw['pid'] } : null;
    case 'fragments': {
      const fragments = fragmentsOf(raw['fragments']);
      return fragments ? { t: 'fragments', fragments } : null;
    }
    case 'frame':
      return isText(raw['id']) && isCount(raw['seq']) && isText(raw['handle']) && isCount(raw['width']) && isCount(raw['height'])
        ? { t: 'frame', id: raw['id'], seq: raw['seq'], handle: raw['handle'], width: raw['width'], height: raw['height'] } : null;
    case 'gone':
      return isText(raw['id']) ? { t: 'gone', id: raw['id'] } : null;
    case 'stop':
      return { t: 'stop' };
    default:
      return null;
  }
}

export class Runtime {
  private readonly start: XrStart;
  private readonly deps: RuntimeDeps;
  private readonly clients = new Map<string, Client>();
  private readonly feeds = new Map<string, PageFeed>();
  private merged: Merged;
  private link: Link | null = null;
  private wantedText = '[]';
  private nextProbe = 0;
  private lingerUntil: number | null = null;   // 没人取用了：到这时还没人取用就断开
  private readonly owed = new Map<string, { c: Client; cmd: Ask }>();   // 这一帧取出、还没回的等结果的指令(「组件 种类 请求号」→)
  private failure = '';                  // 最近一次连接失败的原因，同样的只记一次
  private lastCheck = -Infinity;
  private readonly warned = new Set<string>();
  private finished = false;

  constructor(start: XrStart, deps: RuntimeDeps) {
    this.start = start;
    this.deps = deps;
    this.merged = this.mergeFragments(start.fragments).merged;
  }

  // 连着 SteamVR(worker.ts 据此不停地跑帧循环)
  get live(): boolean {
    return this.link !== null;
  }

  // 收到 stop 并收完尾了
  get done(): boolean {
    return this.finished;
  }

  // 现在取用着的组件
  get users(): readonly string[] {
    return [...this.clients.keys()];
  }

  private log(text: string, level: LogLevel = 'info'): void {
    this.deps.post({ t: 'log', text, level });
  }

  // 同样的警告只记一次
  private warnOnce(text: string): void {
    if (this.warned.has(text)) return;
    this.warned.add(text);
    this.log(text, 'warn');
  }

  private readonly logFn = (text: string, level: LogLevel = 'info'): void => this.log(text, level);

  // ---------- 主线程的消息 ----------

  receive(m: ToRuntime): void {
    if (this.finished) return;
    switch (m.t) {
      case 'start': return;
      case 'acquire': return this.acquire(m.component, m.lease, m.pid, m.created, m.options);
      case 'release':
        if (this.clients.get(m.component)?.lease === m.lease) this.drop(m.component, null);
        return;
      case 'left':
        for (const c of [...this.clients.values()]) if (c.pid === m.pid) this.drop(c.component, 'its process stopped');
        return;
      case 'fragments': return this.setFragments(m.fragments);
      case 'frame': return this.frame(m.id, m.seq, m.handle, m.width, m.height);
      case 'gone':
        this.feeds.get(m.id)?.gone();
        return;
      case 'stop': return this.stop();
    }
  }

  // 组件的第 lease 次取用：替掉它之前的取用
  private acquire(component: string, lease: number, pid: number, created: string, options: XrOptions): void {
    if (this.clients.has(component)) this.drop(component, null);
    let client: Client;
    try {
      client = Client.open(this.deps.ipc, component, lease, pid, created, options, this.deps.now());
    } catch (e) {
      this.deps.post({ t: 'failed', component, lease, reason: errorText(e) });
      this.log(`${component} cannot use the runtime: ${errorText(e)}`, 'warn');
      return;
    }
    this.clients.set(component, client);
    this.lingerUntil = null;
    this.deps.post({ t: 'linked', component, lease, ...client.linked });
    if (this.link) client.push({ kind: 'connected' }, this.logFn);
    else client.writeFrame(this.offFrame(), this.logFn);
    client.wake(true);
    if (!this.link) this.idle();
  }

  // 放掉一个组件(reason 不为 null 时记一行)：收回它的悬浮窗口、还原它预览着的游玩空间、放掉段；
  // 没人取用时过 LINGER_MS 还没人取用才断开(同一个组件放掉再取用时不断开)
  private drop(component: string, reason: string | null): void {
    const c = this.clients.get(component);
    if (!c) return;
    const { link } = this;
    if (link) {
      try {
        if (c.previewing) this.restore(link.vr);
        link.layers.get(component)?.dispose(link.vr);
      } catch { /* SteamVR 已退出 */ }
      link.layers.delete(component);
      for (const r of link.reads.filter(r => r.client === c)) this.endRead(link, r, false);
      link.reads = link.reads.filter(r => r.client !== c);
    }
    c.previewing = false;
    c.close();
    this.clients.delete(component);
    if (reason) this.log(`${component} dropped, ${reason}`, 'warn');
    this.syncFeeds();
    if (this.clients.size === 0 && this.link) this.lingerUntil = this.deps.now() + LINGER_MS;
  }

  // 没人取用已过 LINGER_MS 时断开
  private linger(now: number): void {
    if (this.lingerUntil === null || now < this.lingerUntil) return;
    this.lingerUntil = null;
    this.disconnect();
  }

  private mergeFragments(list: readonly XrFragment[]): { merged: Merged; changed: boolean } {
    const fragments: Fragment[] = [];
    for (const f of list) {
      try {
        const got = readFragment(f.component, f.dir);
        if (got) fragments.push(got);
      } catch (e) {
        this.log(`${f.component} action declarations cannot be read: ${errorText(e)}`, 'warn');
      }
    }
    const merged = mergeActions(fragments, this.start.appKey);
    for (const w of merged.warnings) this.warnOnce(`${w}`);
    let changed = false;
    try {
      changed = writeMerged(this.actionsDir, merged).changed;
    } catch (e) {
      this.log(`cannot write the action manifest: ${errorText(e)}`, 'error');
    }
    return { merged, changed };
  }

  // 装着的组件变了：重新合成动作清单；变了并且连着时断开，马上重连(SetActionManifestPath 要在连接后第一次读动作之前调)
  private setFragments(list: readonly XrFragment[]): void {
    const { merged, changed } = this.mergeFragments(list);
    this.merged = merged;
    if (changed && this.link) {
      this.log('action manifest changed, reconnecting');
      this.disconnect();
      this.nextProbe = 0;
    }
  }

  private get actionsDir(): string {
    return path.join(this.start.dataDir, 'xr');
  }

  private frame(id: string, seq: number, handle: string, width: number, height: number): void {
    const feed = this.feeds.get(id);
    let h: bigint | null = null;
    try {
      h = BigInt(handle);
    } catch { /* 句柄不是数 */ }
    if (!feed || h === null) {
      this.deps.post({ t: 'release', id, seq });
      return;
    }
    feed.hold({ seq, handle: h, width, height });
  }

  // 线程里出了没接住的错误、要退出时收尾：断开(拆悬浮窗口、放掉显卡设备、结束连接)、放掉各组件的段；不回 stopped。
  // 页面的帧不逐个还，主线程在线程退出后统一释放
  abort(): void {
    if (this.finished) return;
    this.finished = true;
    try {
      this.disconnect(false);
    } finally {
      for (const c of this.clients.values()) c.close();
      this.clients.clear();
      this.feeds.clear();
    }
  }

  // 收尾后回 stopped；页面的帧同样留给主线程统一释放
  private stop(): void {
    this.disconnect(false);
    for (const c of this.clients.values()) c.close();
    this.clients.clear();
    this.feeds.clear();
    this.finished = true;
    this.deps.post({ t: 'stopped' });
  }

  // ---------- 没连着时 ----------

  // 每秒一次：判组件死没死，答没连着时的指令，到时间就探测
  idle(): void {
    if (this.finished) return;
    const now = this.deps.now();
    this.housekeep(now);
    this.linger(now);
    if (this.link) return;
    for (const c of this.clients.values()) {
      c.drainCommands(cmd => this.offline(c, cmd), this.logFn);
      c.wake(false);
    }
    if (this.clients.size > 0 && now >= this.nextProbe) this.probe(now);
  }

  // 没连着时的指令：图像照存，要结果的按没有回
  private offline(c: Client, cmd: XrCommand): void {
    if (cmd.kind === 'image') return this.image(c, cmd.name, cmd.width, cmd.height, cmd.pixels);
    if (isAsk(cmd)) c.push(noAnswer(cmd), this.logFn);
  }

  private image(c: Client, name: string, width: number, height: number, pixels: Uint8Array): void {
    if (!c.putImage(name, width, height, pixels)) this.warnOnce(`${c.component} uploaded too many images, ${name} ignored`);
  }

  private probe(now: number): void {
    this.nextProbe = now + PROBE_MS;
    try {
      if (!this.deps.backend.running()) {
        forgetSpace();
        this.failure = '';
        return;
      }
      this.connect();
      this.failure = '';
    } catch (e) {
      const text = errorText(e);
      if (text !== this.failure) this.log(`${text}`, 'error');
      this.failure = text;
    }
  }

  private connect(): void {
    const { backend } = this.deps;
    const vr = backend.connect();
    let gpu: Gpu | null = null;
    try {
      gpu = backend.gpu(vr.outputLuid());
      const spec: AppSpec = { appKey: this.start.appKey, exe: this.start.exe, args: this.start.args, actions: path.join(this.actionsDir, 'actions.json') };
      const manifest = writeAppManifest(this.actionsDir, spec);
      register(vr, manifest, spec, this.deps.pid, text => this.log(text, 'warn'));
      const hand = (): HandInfo => ({ device: -1, tipAt: -Infinity, tip: null, model: '', noted: '' });
      this.link = {
        vr, gpu, spaces: new Spaces(text => this.log(text)), hz: vr.refreshRate(), headset: vr.headset(), sync: true, syncFails: 0, syncRetry: 0,
        hands: { left: vr.handle('hand', '/user/hand/left'), right: vr.handle('hand', '/user/hand/right') },
        controllers: { left: hand(), right: hand() },
        handles: new Map(), layers: new Map(), reads: [], seq: 0,
      };
    } catch (e) {
      try { gpu?.dispose(); } catch { /* 设备已丢失 */ }
      try { vr.shutdown(); } catch { /* SteamVR 已退出 */ }
      throw e;
    }
    for (const feed of this.feeds.values()) feed.attach(gpu);
    this.log(`steamvr connected${this.link.headset ? `, ${this.link.headset}` : ''}`);
    this.deps.post({ t: 'state', connected: true, headset: this.link.headset });
    for (const c of this.clients.values()) {
      c.push({ kind: 'connected' }, this.logFn);
      c.wake(false);
    }
  }

  // 断开：还原预览着的游玩空间、拆掉悬浮窗口、还掉帧(giveBack 为假时不还，见 abort)、放掉显卡设备和连接，告诉组件；
  // 过探测间隔再重连
  private disconnect(giveBack = true): void {
    const { link } = this;
    if (!link) return;
    this.link = null;
    this.lingerUntil = null;
    this.nextProbe = this.deps.now() + PROBE_MS;
    const { vr, gpu } = link;
    for (const r of link.reads) this.endRead(link, r);
    try {
      if ([...this.clients.values()].some(c => c.previewing)) this.restore(vr);
    } catch { /* SteamVR 已退出 */ }
    for (const set of link.layers.values()) set.dispose(vr);
    for (const feed of this.feeds.values()) feed.detach(giveBack);
    try { gpu.dispose(); } catch { /* 设备已丢失 */ }
    try { vr.shutdown(); } catch { /* SteamVR 已退出 */ }
    this.log('steamvr disconnected');
    this.deps.post({ t: 'state', connected: false, headset: '' });
    const off = this.offFrame();
    for (const c of this.clients.values()) {
      c.previewing = false;
      c.push({ kind: 'disconnected' }, this.logFn);
      c.writeFrame(off, this.logFn);
      c.wake(true);
    }
  }

  // 工作副本还原成生效的配置并收起预览
  private restore(vr: Vr): void {
    vr.revert();
    vr.hidePreview();
  }

  private offFrame(): XrFrame {
    return {
      seq: 0, time: this.deps.timeOrigin + this.deps.now(), hz: 0, session: 'off', headset: '', dashboard: false,
      poses: {}, controllers: { left: null, right: null }, actions: {}, layers: {},
    };
  }

  // ---------- 连着时 ----------

  // 等下一帧：WaitFrameSync；它出错或超时时这一帧用计时器按刷新率补，下一帧再试；
  // 连续 SYNC_FAILS 次都不成时改用计时器，记一行 warn。计时器定拍时每 SYNC_RETRY_MS 再试一次，最多等一帧的时长，
  // 成了就回到 WaitFrameSync(头显刚连上时合成器还没出画面，等帧会一直超时)
  pace(): void {
    const { link } = this;
    if (!link) return;
    const period = 1000 / Math.min(HZ_MAX, Math.max(HZ_MIN, link.hz));
    const start = this.deps.now();
    if (link.sync || start >= link.syncRetry) {
      let code: number;
      try {
        code = link.vr.waitSync(link.sync ? SYNC_MS : Math.ceil(period));
      } catch (e) {
        this.log(`${errorText(e)}`, 'error');
        return this.disconnect();
      }
      if (code === 0) {
        if (!link.sync) this.log('WaitFrameSync works again, pacing by the compositor');
        link.sync = true;
        link.syncFails = 0;
        return;
      }
      if (link.sync && ++link.syncFails >= SYNC_FAILS) {
        link.sync = false;
        this.log(`WaitFrameSync failed ${SYNC_FAILS} times in a row (last ${code}), pacing by timer`, 'warn');
      }
      if (!link.sync) link.syncRetry = start + SYNC_RETRY_MS;
    }
    this.deps.backend.sleep(Math.max(0, period - (this.deps.now() - start)));
  }

  // 一帧。出错时断开，这一帧取出了还没回的等结果的指令都按没有回
  tick(): void {
    const { link } = this;
    if (!link || this.finished) return;
    const now = this.deps.now();
    this.owed.clear();
    try {
      this.step(link, now);
    } catch (e) {
      if (this.deps.backend.lost(e)) this.log(`display adapter lost: ${errorText(e)}`, 'error');
      else this.log(`${errorText(e)}`, 'error');
      this.disconnect();
      for (const { c, cmd } of this.owed.values()) c.push(noAnswer(cmd), this.logFn);
      this.owed.clear();
    }
    this.housekeep(now);
    this.linger(now);
  }

  // 回一条等结果的指令，从欠着的名单里删掉
  private answer(c: Client, result: XrResult): void {
    this.owed.delete(`${c.component} ${result.kind} ${result.request}`);
    c.push(result, this.logFn);
  }

  private step(link: Link, now: number): void {
    const { vr } = link;
    const types = vr.events();
    if (types.includes(EVENT_QUIT)) {
      link.spaces.quit();
      return this.disconnect();
    }
    const general = types.flatMap(t => EVENTS[t] ?? []);
    const device = (role: number): number => {
      const i = vr.roleIndex(role);
      return i >= 1 && i < MAX_DEVICES ? i : -1;
    };
    const devices: Record<XrDevice, number> = { head: 0, left: device(ROLE_LEFT), right: device(ROLE_RIGHT) };
    const poses = link.spaces.update(vr);
    if (link.spaces.switched) general.push({ kind: 'universe' });
    const dashboard = vr.dashboard();
    this.controllers(link, devices, now);

    let changed = false;
    for (const c of this.clients.values()) {
      if (!c.readDesired(this.logFn)) continue;
      changed = true;
      link.layers.get(c.component)?.retry();
    }
    if (changed) this.syncFeeds();
    for (const feed of this.feeds.values()) {
      const owner = this.clients.get(feed.component);
      feed.active = owner !== undefined && LayerSet.uses(owner.component, owner.desired.layers, feed.id);
    }

    // 动作集在指令之前激活：和动作集一起写的振动等指令用的是这一帧的动作集
    this.activate(link);

    // 先取出全部指令、记下等结果的，再逐条执行
    const drained: [Client, XrCommand][] = [];
    for (const c of this.clients.values()) c.drainCommands(cmd => void drained.push([c, cmd]), this.logFn);
    for (const [c, cmd] of drained) if (isAsk(cmd)) this.owed.set(`${c.component} ${cmd.kind} ${cmd.request}`, { c, cmd });
    const later: (() => void)[] = [];
    for (const [c, cmd] of drained) this.command(link, c, cmd, poses, later, now);

    for (const feed of this.feeds.values()) feed.step(now);

    const states = new Map<string, Record<string, XrLayerState>>();
    for (const c of this.clients.values()) {
      let set = link.layers.get(c.component);
      if (!set) link.layers.set(c.component, set = new LayerSet(this.start.appKey, c.component));
      states.set(c.component, set.apply(c.desired.layers, { vr, spaces: link.spaces, devices, feeds: this.feeds, images: c.images, log: this.logFn }));
    }
    for (const fn of later) fn();
    this.pollEyes(link, now);

    link.seq++;
    for (const c of this.clients.values()) {
      const posed: Partial<Record<XrSpace, Record<XrDevice, XrPose>>> = {};
      for (const space of c.wants.spaces) {
        const read = poses[space];
        const at = (d: XrDevice): XrPose => (devices[d] < 0 ? NO_POSE : read(devices[d]));
        posed[space] = { head: at('head'), left: at('left'), right: at('right') };
      }
      const frame: XrFrame = {
        seq: link.seq, time: this.deps.timeOrigin + now, hz: link.hz, session: 'tracking', headset: link.headset, dashboard,
        poses: posed,
        controllers: {
          left: devices.left < 0 ? null : { index: devices.left, model: link.controllers.left.model, tip: link.controllers.left.tip },
          right: devices.right < 0 ? null : { index: devices.right, model: link.controllers.right.model, tip: link.controllers.right.tip },
        },
        actions: this.actionValues(link, c),
        layers: states.get(c.component) ?? {},
      };
      c.writeFrame(frame, this.logFn);
      for (const e of general) c.push(e, this.logFn);
      c.wake(c.wants.frames);
    }
  }

  // 两只手柄：设备换了时取模型名和指尖(新设备没报模型名时为空串)；有设备却没取到指尖时隔 TIP_RETRY_MS 再取
  private controllers(link: Link, devices: Readonly<Record<XrDevice, number>>, now: number): void {
    for (const hand of HANDS) {
      const info = link.controllers[hand];
      const device = devices[hand];
      if (device === info.device && (info.tip || device < 0 || now - info.tipAt < TIP_RETRY_MS)) continue;
      const changed = device !== info.device;
      info.device = device;
      info.tipAt = now;
      if (changed) info.model = '';
      if (device < 0) {
        info.tip = null;
        continue;
      }
      const tip = link.vr.tip(device, link.hands[hand]);
      info.tip = tip.mat;
      if (tip.model) info.model = tip.model;
      const text = tip.mat ? `${hand} controller model ${tip.model}` : `${hand} controller ${tip.model || 'without a render model name'} has no tip`;
      if (text !== info.noted) this.log(text, tip.mat ? 'info' : 'warn');
      info.noted = text;
    }
  }

  // 动作集或动作的句柄；取不到时记一次、为 null
  private handleOf(link: Link, kind: 'set' | 'action', name: string): Handle | null {
    const key = `${kind} ${name}`;
    if (link.handles.has(key)) return link.handles.get(key) ?? null;
    let h: Handle | null = null;
    try {
      h = link.vr.handle(kind, name);
    } catch (e) {
      this.warnOnce(`${errorText(e)}`);
    }
    link.handles.set(key, h);
    return h;
  }

  // 动作集是不是组件 c 自己声明的；不是时记一次
  private owns(c: Client, set: string): boolean {
    if (this.merged.sets.get(lower(set)) === c.component) return true;
    this.warnOnce(`${c.component} uses action set ${set}, which it did not declare`);
    return false;
  }

  // 激活各组件期望的动作集：挡住游戏的用悬浮窗口应用能用的最高优先级
  private activate(link: Link): void {
    const sets = new Map<string, number>();
    for (const c of this.clients.values()) {
      for (const s of c.desired.sets) {
        if (!this.owns(c, s.name)) continue;
        sets.set(s.name, Math.max(sets.get(s.name) ?? 0, s.block ? PRIORITY_BLOCK : 0));
      }
    }
    link.vr.activate([...sets].flatMap(([name, priority]) => {
      const set = this.handleOf(link, 'set', name);
      return set === null ? [] : [{ set, priority }];
    }));
  }

  // 组件 c 声明的动作这一帧在两只手上的读数
  private actionValues(link: Link, c: Client): Record<string, Record<XrHand, XrActionValue>> {
    const out: Record<string, Record<XrHand, XrActionValue>> = {};
    for (const decl of this.merged.actions.get(c.component) ?? []) {
      if (decl.type === 'vibration' || decl.type === 'pose' || decl.type === 'skeleton') continue;
      const action = this.handleOf(link, 'action', decl.name);
      const read = (hand: XrHand): XrActionValue => {
        if (action === null) return NO_VALUE;
        if (decl.type === 'boolean') {
          const d = link.vr.digital(action, link.hands[hand]);
          return { bound: d.bound, down: d.down, changed: d.changed, x: 0, y: 0, origin: d.origin };
        }
        const a = link.vr.analog(action, link.hands[hand]);
        return { bound: a.bound, down: false, changed: false, x: a.x, y: a.y, origin: a.origin };
      };
      out[decl.name] = { left: read('left'), right: read('right') };
    }
    return out;
  }

  // 一条指令；求交要等悬浮窗口核对完，放进 later
  private command(link: Link, c: Client, cmd: XrCommand, poses: FramePoses, later: (() => void)[], now: number): void {
    const { vr } = link;
    switch (cmd.kind) {
      case 'image': return this.image(c, cmd.name, cmd.width, cmd.height, cmd.pixels);
      case 'pulse': {
        const decl = (this.merged.actions.get(c.component) ?? []).find(d => lower(d.name) === lower(cmd.action));
        if (decl?.type !== 'vibration') return this.warnOnce(`${c.component} pulses ${cmd.action}, which is not its vibration action`);
        const action = this.handleOf(link, 'action', decl.name);
        if (action !== null) vr.pulse(action, link.hands[cmd.hand], cmd.seconds, cmd.strength);
        return;
      }
      case 'hit':
        later.push(() => {
          const h = link.layers.get(c.component)?.handleOf(cmd.layer) ?? null;
          const dir = unit([...cmd.dir] as Vec3);
          const ray = link.spaces.ray(cmd.space, [...cmd.source] as Vec3, dir);
          const got = h === null ? null : vr.intersect(h, ray.origin, ray.source, ray.dir);
          this.answer(c, { kind: 'hit', request: cmd.request, hit: got ? { u: got.u, v: got.v, point: add([...cmd.source] as Vec3, scale(dir, got.distance)) } : null });
        });
        return;
      case 'bindings': {
        if (!this.owns(c, cmd.set)) return;
        const set = this.handleOf(link, 'set', cmd.set);
        const code = set === null ? -1 : vr.openBindings(this.start.appKey, set);
        if (code !== 0) this.log(`binding ui failed: ${code}`, 'warn');
        return;
      }
      // SteamVR 的安全边界相对站立空间的原点，给组件的换到原始空间
      case 'room': {
        const standing = vr.standing();
        this.answer(c, { kind: 'room', request: cmd.request, room: standing ? { standing, bounds: moveQuads(vr.bounds(), standing) } : null });
        return;
      }
      // 组件给的安全边界在原始空间里，换回新原点下的坐标再写；没给时现有的边界按新旧原点重新换算(墙留在真实房间里)。
      // 原点不是刚体变换时不做
      case 'preview': {
        const next = [...cmd.room.standing];
        if (!isRigid(next)) return this.warnOnce(`${c.component} previews a standing origin that is not a rigid transform`);
        const toNext = invert(next);
        const old = cmd.room.bounds.length > 0 ? null : vr.standing();
        const quads = cmd.room.bounds.length > 0 ? moveQuads(quadsOf(cmd.room), toNext) : old && moveQuads(vr.bounds(), mul(toNext, old));
        c.previewing = true;
        vr.setStanding(next);
        if (quads) vr.setBounds(quads);
        vr.showPreview();
        return;
      }
      case 'commit': {
        const ok = vr.commit();
        if (ok) {
          vr.hidePreview();
          c.previewing = false;
        }
        this.answer(c, { kind: 'commit', request: cmd.request, ok });
        return;
      }
      case 'revert':
        this.restore(vr);
        c.previewing = false;
        return;
      case 'eye': return this.startEye(link, c, cmd, poses, now);
    }
  }

  // 开始读回一块眼睛图像(进了读回名单的由读回的收尾回复)；取不到时按没有回
  private startEye(link: Link, c: Client, cmd: Extract<XrCommand, { kind: 'eye' }>, poses: FramePoses, now: number): void {
    const fail = (): void => this.answer(c, noAnswer(cmd));
    if (!c.eyes) return fail();
    const { vr, gpu } = link;
    const { backend } = this.deps;
    let view: unknown;
    try {
      view = vr.mirror(cmd.eye, gpu.device);
    } catch (e) {
      const code = backend.mirrorError(e);
      if (code === null) throw e;
      this.warnOnce(`eye image is not available: ${code}`);
      return fail();
    }
    let texture: unknown = null;
    let query: unknown = null;
    let reading: Reading | null = null;
    try {
      texture = gpu.textureOf(view);
      const info = gpu.describe(texture);
      query = gpu.createQuery();
      reading = gpu.beginRead(texture, cmd.box, query);
      link.reads.push({
        client: c, request: cmd.request, eye: cmd.eye, box: cmd.box, view, texture, query, reading, width: info.width, height: info.height, until: now + EYE_MS,
        frustum: vr.frustum(cmd.eye), eyeToHead: vr.eyeToHead(cmd.eye), head: poses[cmd.space](0), bitmap: null, freed: false,
      });
      this.owed.delete(`${c.component} eye ${cmd.request}`);
    } catch (e) {
      try {
        if (reading) gpu.release(reading.staging);
        gpu.release(query);
        gpu.release(texture);
        vr.releaseMirror(view);
      } catch { /* 设备已丢失或 SteamVR 已退出 */ }
      if (backend.lost(e)) throw e;
      this.log(`${c.component} eye image: ${errorText(e)}`, 'warn');
      fail();
    }
  }

  // 读回做完的写进组件的大图区并告诉它；像素一到内存就放掉镜像纹理、读回纹理和查询；
  // 大图区的槽都还没被组件读完时留到下一帧再写；超时的按没有回。
  // 结束了的一次读回先从名单里拿掉再收尾，中途出错(设备丢失)断开时只收尾还在名单里的
  private pollEyes(link: Link, now: number): void {
    for (const r of [...link.reads]) {
      if (!r.bitmap && link.gpu.done(r.query)) {
        r.bitmap = link.gpu.finishRead(r.reading);
        if (r.bitmap) this.freeRead(link, r);
      }
      const { bitmap } = r;
      const area = r.client.eyes;
      if ((!bitmap || area?.ready() === false) && now < r.until) continue;
      link.reads = link.reads.filter(x => x !== r);
      try {
        const published = bitmap && area ? area.publish(bitmap.rgba.length, offset => r.client.memory.write(offset, bitmap.rgba)) : null;
        if (!bitmap) this.log(`${r.client.component} eye image not read back in ${EYE_MS} ms`, 'warn');
        else if (!published) {
          const why = area?.ready() === false ? `no eye slot was free in ${EYE_MS} ms` : `${bitmap.rgba.length} bytes do not fit an eye slot`;
          this.log(`${r.client.component} eye image read back but dropped: ${why}`, 'warn');
        }
        r.client.push({
          kind: 'eye', request: r.request, eye: published && {
            eye: r.eye, box: r.box, width: r.width, height: r.height, slot: published.slot, slotSeq: published.seq,
            frustum: r.frustum, eyeToHead: r.eyeToHead, head: r.head,
          },
        }, this.logFn);
      } finally {
        this.endRead(link, r, false);
      }
    }
  }

  // 放掉一次读回用的显卡和 SteamVR 的东西(只放一次)
  private freeRead(link: Link, r: EyeRead): void {
    if (r.freed) return;
    r.freed = true;
    try {
      link.gpu.release(r.reading.staging);
      link.gpu.release(r.query);
      link.gpu.release(r.texture);
      link.vr.releaseMirror(r.view);
    } catch { /* 设备已丢失或 SteamVR 已退出 */ }
  }

  // 收尾一次读回；answer 为真时按没有回
  private endRead(link: Link, r: EyeRead, answer = true): void {
    this.freeRead(link, r);
    if (answer) r.client.push({ kind: 'eye', request: r.request, eye: null }, this.logFn);
  }

  // 按各组件的期望状态建和拆页面的收帧方，名单变了告诉主线程
  private syncFeeds(): void {
    const want = new Map<string, string>();
    for (const c of this.clients.values()) {
      for (const l of c.desired.layers) {
        const id = pageId(c.component, l);
        if (id !== null && !want.has(id)) want.set(id, c.component);
      }
    }
    for (const [id, feed] of this.feeds) {
      if (want.get(id) === feed.component) continue;
      feed.detach();
      this.feeds.delete(id);
    }
    for (const [id, component] of want) {
      if (this.feeds.has(id)) continue;
      const feed = new PageFeed(id, component, seq => this.deps.post({ t: 'release', id, seq }));
      if (this.link) feed.attach(this.link.gpu);
      this.feeds.set(id, feed);
    }
    const pages: XrWanted[] = [...want].map(([id, component]) => ({ component, id })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const text = JSON.stringify(pages);
    if (text === this.wantedText) return;
    this.wantedText = text;
    this.deps.post({ t: 'wanted', pages });
  }

  // 判组件死没死：进程句柄有信号、心跳 HEARTBEAT_MS 没变
  private housekeep(now: number): void {
    if (now - this.lastCheck < CHECK_MS) return;
    this.lastCheck = now;
    for (const c of [...this.clients.values()]) {
      if (c.exited()) this.drop(c.component, 'its process exited');
      else if (c.stale(now) > HEARTBEAT_MS) this.drop(c.component, `no heartbeat for ${HEARTBEAT_MS} ms`);
    }
  }
}
