// 显示方和 SteamVR 的一次连接：对 OpenVR 函数表的薄封装，只封装组件用到的方法。
// 面板空间(姿态、悬浮窗口的位置、射线共用的坐标系)有两种：
// 不跟着游玩空间时就是站立空间，姿态、位置、射线原样交给 SteamVR。
// 跟着游玩空间时是定下基准那一刻的站立空间：基准 = 那一刻原始空间到站立空间的变换；之后设备的姿态按原始空间取、乘上基准，
// 悬浮窗口的位置和射线乘上基准的逆、按原始空间交给 SteamVR。别的程序挪动游玩空间改的是原始空间到站立空间的变换，
// 原始空间里的设备姿态不变，悬浮窗口和射线又是按原始空间给的，所以面板空间留在真实房间里，悬浮窗口不每帧重新放。
// 基准在头显的姿态有效的那一帧定下；头显的追踪空间编号换了(原始空间换了一个)时重新定。

import koffi from 'koffi';
import { closeOpenVr, openTables, runtimeRunning } from '../../_shared/openvr/entry.ts';
import { applyDir, applyPoint, distance, IDENTITY, invert, mul, position, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import type { Tables } from '../../_shared/openvr/protos.ts';
import {
  DEFAULT_HZ, EVENTS_MAX, EVENT_QUIT, HMD_DEVICE, matrixOf, MAX_DEVICES, ORIGIN_RAW, ORIGIN_STANDING, OVERLAY_KEY_IN_USE, PROP_DISPLAY_FREQUENCY,
  PROP_RENDER_MODEL, PROP_UNIVERSE_ID, RGBA_BYTES, SIZE, TEXTURE_DIRECTX, TrackedDevicePose, type RawPose,
} from '../../_shared/openvr/structs.ts';
import { levelBetween } from './geometry.ts';
import type { ConnectOptions, Handle, Pose, Tip, Vr } from './api.ts';

const MODEL_NAME_BYTES = 1024;        // 读设备模型名的缓冲大小(字节)

// OpenVR 用到的五个接口的函数表
export type VrTables = Pick<Tables, 'system' | 'overlay' | 'input' | 'applications' | 'renderModels'>;

// 跟着游玩空间时的基准：头显在哪个追踪空间(编号，0 = 不知道)里定下的、原始空间到面板空间的变换
export interface SpaceMemory {
  id: bigint;
  base: Mat34 | null;
}
// 这个进程里最近一次连接定下的基准：再连上(组件重新加载、断开重连)、追踪空间没换时接着用，面板不跳。
// 收到 SteamVR 的退出事件、探测到 SteamVR 没在运行、以不跟着游玩空间的方式连上时清掉
const SPACE: SpaceMemory = { id: 0n, base: null };

// 忘掉留给下一次连接的基准
function forget(kept: SpaceMemory): void {
  kept.id = 0n;
  kept.base = null;
}

// 装了 SteamVR 且 vrserver 正在运行；没在运行时忘掉留着的基准
export function steamVrRunning(): boolean {
  if (runtimeRunning()) return true;
  forget(SPACE);
  return false;
}

function makeSystem(t: Tables['system']) {
  return {
    poses: t.fn<[number, number, unknown, number], void>('GetDeviceToAbsoluteTrackingPose'),
    rawToStanding: t.fn<[], unknown>('GetRawZeroPoseToStandingAbsoluteTrackingPose'),
    roleIndex: t.fn<[number], number>('GetTrackedDeviceIndexForControllerRole'),
    stringProp: t.fn<[number, number, Buffer, number, number[]], number>('GetStringTrackedDeviceProperty'),
    floatProp: t.fn<[number, number, number[]], number>('GetFloatTrackedDeviceProperty'),
    uint64Prop: t.fn<[number, number, number[]], unknown>('GetUint64TrackedDeviceProperty'),
    outputDevice: t.fn<[bigint[], number, null], void>('GetOutputDevice'),
    pollEvent: t.fn<[Record<string, unknown>, number], boolean>('PollNextEvent'),
  };
}

function makeOverlay(t: Tables['overlay']) {
  return {
    find: t.fn<[string, Handle[]], number>('FindOverlay'),
    create: t.fn<[string, string, Handle[]], number>('CreateOverlay'),
    destroy: t.fn<[Handle], number>('DestroyOverlay'),
    show: t.fn<[Handle], number>('ShowOverlay'),
    hide: t.fn<[Handle], number>('HideOverlay'),
    width: t.fn<[Handle, number], number>('SetOverlayWidthInMeters'),
    sortOrder: t.fn<[Handle, number], number>('SetOverlaySortOrder'),
    raw: t.fn<[Handle, Uint8Array, number, number, number], number>('SetOverlayRaw'),
    texture: t.fn<[Handle, object], number>('SetOverlayTexture'),
    setTransform: t.fn<[Handle, number, object], number>('SetOverlayTransformAbsolute'),
    setTransformRelative: t.fn<[Handle, number, object], number>('SetOverlayTransformTrackedDeviceRelative'),
    intersect: t.fn<[Handle, object, Record<string, unknown>], boolean>('ComputeOverlayIntersection'),
  };
}

function makeInput(t: Tables['input']) {
  return {
    manifest: t.fn<[string], number>('SetActionManifestPath'),
    setHandle: t.fn<[string, Handle[]], number>('GetActionSetHandle'),
    actionHandle: t.fn<[string, Handle[]], number>('GetActionHandle'),
    sourceHandle: t.fn<[string, Handle[]], number>('GetInputSourceHandle'),
    update: t.fn<[object, number, number], number>('UpdateActionState'),
    digital: t.fn<[Handle, Record<string, unknown>, number, Handle], number>('GetDigitalActionData'),
  };
}

export interface OpenVrOptions extends ConnectOptions {
  kept?: SpaceMemory;   // 基准记在哪，不给时记在这个模块里
}

export class OpenVR implements Vr {
  // 以悬浮窗口应用身份连接 SteamVR；失败抛出带错误码的 Error，建不出来时结束已经做完的初始化
  static connect(options: ConnectOptions): OpenVR {
    const tables = openTables(['system', 'overlay', 'input', 'applications', 'renderModels']);
    try {
      return new OpenVR(tables, options);
    } catch (e) {
      closeOpenVr();
      throw e;
    }
  }

  private readonly poseBuf: unknown = koffi.alloc(TrackedDevicePose, MAX_DEVICES);
  private readonly probeBuf: unknown = koffi.alloc(TrackedDevicePose, 1);   // 定基准时另取一次头显的姿态用
  private readonly owned = new Map<string, Handle>();   // 这次连接里自己建的、还没销毁成的悬浮窗口：键 → 句柄
  private readonly follow: boolean;                      // 面板空间跟着游玩空间
  private readonly log: ConnectOptions['log'];
  private readonly kept: SpaceMemory;
  private base: Mat34 | null = null;                     // 基准：原始空间 → 面板空间；还没定时为 null，这期间面板空间是站立空间
  private toRaw: Mat34 | null = null;                    // 基准的逆：面板空间 → 原始空间
  private universe = 0n;                                 // 基准是在哪个追踪空间里定的(编号)，0 = 不知道
  private baseFailed = false;                            // 定不出基准的日志记过了
  private readonly spots = new Map<Handle, Mat34>();     // 跟着游玩空间时，各个悬浮窗口最近一次放在面板空间里的哪(跟着设备的不在里面)
  private readonly sys: ReturnType<typeof makeSystem>;
  private readonly ov: ReturnType<typeof makeOverlay>;
  private readonly inp: ReturnType<typeof makeInput>;
  private readonly apps: { add: (p: string, temp: boolean) => number; installed: (k: string) => boolean; autoLaunch: (k: string, on: boolean) => number };
  private readonly component: (model: string, comp: string, device: Handle, mode: object, out: Record<string, unknown>) => boolean;

  // 从各接口的函数表里取出用到的函数；连接 SteamVR 用 OpenVR.connect()
  constructor(tables: VrTables, options: OpenVrOptions) {
    this.follow = options.follow;
    this.log = options.log;
    this.kept = options.kept ?? SPACE;
    // 不跟着游玩空间的连接按站立空间放面板，留着的基准对不上布局里的位置
    if (!this.follow) forget(this.kept);
    this.sys = makeSystem(tables.system);
    this.ov = makeOverlay(tables.overlay);
    this.inp = makeInput(tables.input);
    const a = tables.applications;
    this.apps = {
      add: a.fn('AddApplicationManifest'),
      installed: a.fn('IsApplicationInstalled'),
      autoLaunch: a.fn('SetApplicationAutoLaunch'),
    };
    this.component = tables.renderModels.fn('GetComponentStateForDevicePath');
  }

  shutdown(): void {
    this.owned.clear();
    this.spots.clear();
    closeOpenVr();
  }

  // ---------- 系统 ----------

  // 头显所在显卡的 LUID(建 D3D 设备用)，0 = 未知
  outputLuid(): bigint {
    const out = [0n];
    this.sys.outputDevice(out, TEXTURE_DIRECTX, null);
    return BigInt(out[0] ?? 0);
  }

  // 头显刷新率(Hz)，无法获取时为 DEFAULT_HZ
  refreshRate(): number {
    const err = [0];
    const hz = this.sys.floatProp(0, PROP_DISPLAY_FREQUENCY, err);
    return err[0] === 0 && hz > 0 ? hz : DEFAULT_HZ;
  }

  roleIndex(role: number): number {
    return this.sys.roleIndex(role);
  }

  // 当前所有设备在面板空间里的姿态，按设备序号取。跟着游玩空间时：基准还没定的，头显的姿态有效就定下来；
  // 定了的按原始空间取、乘上基准(姿态无效的设备留着的旧矩阵也乘)，头显的追踪空间编号换了就重新定
  poses(): (index: number) => Pose {
    if (this.follow && this.base) {
      this.sys.poses(ORIGIN_RAW, 0, this.poseBuf, MAX_DEVICES);
      const id = this.universeId();
      if (id !== 0n && id !== this.universe) {
        if (this.universe === 0n) this.kept.id = this.universe = id;
        else if (this.head(this.poseBuf)) this.rebase(ORIGIN_RAW, id, false);
      }
    } else {
      this.sys.poses(ORIGIN_STANDING, 0, this.poseBuf, MAX_DEVICES);
      if (this.follow && this.head(this.poseBuf) && this.rebase(ORIGIN_STANDING, this.universeId(), true)) {
        this.sys.poses(ORIGIN_RAW, 0, this.poseBuf, MAX_DEVICES);
      }
    }
    const { base } = this;
    return index => {
      if (index < 0 || index >= MAX_DEVICES) return { valid: false, mat: IDENTITY };
      const p = koffi.decode(this.poseBuf, index * SIZE.pose, TrackedDevicePose) as RawPose;
      const mat = p.mDeviceToAbsoluteTracking.m as Mat34;
      return { valid: p.bPoseIsValid && p.bDeviceIsConnected, mat: base ? mul(base, mat) : mat };
    };
  }

  // 头显当前的追踪空间编号；读不到、没有时为 0
  private universeId(): bigint {
    const err = [0];
    const v = this.sys.uint64Prop(HMD_DEVICE, PROP_UNIVERSE_ID, err);
    if (err[0] !== 0) return 0n;
    if (typeof v === 'bigint') return v;
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? BigInt(v) : 0n;
  }

  // 姿态缓冲里头显的姿态；无效时为 null
  private head(buf: unknown): Mat34 | null {
    const p = koffi.decode(buf, HMD_DEVICE * SIZE.pose, TrackedDevicePose) as RawPose;
    return p.bPoseIsValid && p.bDeviceIsConnected ? Array.from(p.mDeviceToAbsoluteTracking.m) as Mat34 : null;
  }

  // 定基准。held 是姿态缓冲里的姿态取自哪个空间(头显在里面有效)，id 是头显这一刻的追踪空间编号。
  // 基准按次序取：first(这次连接头一回定)且这个进程里上一次连接在同一个追踪空间里定过的，接着用那一份；
  // SteamVR 给的原始空间到站立空间的变换(是刚体变换才用)；头显在站立空间和原始空间里的两个姿态之间的变换。
  // 定下以后把记着的悬浮窗口按原始空间重新放一遍。都取不到时不定(日志只记一次)，已经定了的基准留着，返回 false
  private rebase(held: number, id: bigint, first: boolean): boolean {
    this.sys.poses(held === ORIGIN_RAW ? ORIGIN_STANDING : ORIGIN_RAW, 0, this.probeBuf, 1);
    const here = this.head(this.poseBuf);
    const there = this.head(this.probeBuf);
    const standing = held === ORIGIN_RAW ? there : here;
    const raw = held === ORIGIN_RAW ? here : there;
    const reuse = first && id !== 0n && id === this.kept.id ? this.kept.base : null;
    const given = reuse ? null : matrixOf(this.sys.rawToStanding());
    const base = reuse ?? given ?? (standing && raw ? levelBetween(standing, raw) : null);
    if (!base) {
      if (!this.baseFailed) this.log(`vr: cannot read the play space origin, panels stay in the ${this.base ? 'previous play space' : 'standing space'}`, 'warn');
      this.baseFailed = true;
      return false;
    }
    this.baseFailed = false;
    this.base = base;
    this.toRaw = invert(base);
    this.universe = id;
    this.kept.id = id;
    this.kept.base = base;
    for (const [h, mat] of this.spots) this.ov.setTransform(h, ORIGIN_RAW, { m: mul(this.toRaw, mat) });
    // 头显按基准算出的位置和它在站立空间里的位置差多少(米)：定基准时游玩空间正被挪着就不是 0
    const shift = standing && raw ? distance(position(mul(base, raw)), position(standing)) : null;
    this.log(`vr: play space origin from ${reuse ? 'last connection' : given ? 'chaperone' : 'head pose'}, universe ${id}${shift === null ? '' : `, shifted ${shift.toFixed(2)} m`}`);
    return true;
  }

  // 设备的模型名；读不到时为空串
  private renderModelName(index: number): string {
    const buf = Buffer.alloc(MODEL_NAME_BYTES);
    const n = this.sys.stringProp(index, PROP_RENDER_MODEL, buf, buf.length, [0]);
    return n > 1 ? buf.toString('utf8', 0, n - 1) : '';
  }

  // 取出所有待处理事件的类型；SteamVR 正在退出时忘掉留给下一次连接的基准
  events(): number[] {
    const types: number[] = [];
    for (let k = 0; k < EVENTS_MAX; k++) {
      const ev: Record<string, unknown> = {};
      if (!this.sys.pollEvent(ev, SIZE.event)) break;
      types.push(Number(ev['eventType'] ?? 0));
    }
    if (types.includes(EVENT_QUIT)) forget(this.kept);
    return types;
  }

  // ---------- 悬浮窗口 ----------

  // 建一个悬浮窗口；键被这次连接里自己建的、没销毁成的悬浮窗口占着时找到那一个接着用，并把它隐藏。
  // 键被别的程序占着时照样抛出，不碰那个悬浮窗口
  overlay(key: string, name: string): Handle {
    const out: Handle[] = [0];
    const e = this.ov.create(key, name, out);
    if (e === OVERLAY_KEY_IN_USE && this.owned.has(key) && this.ov.find(key, out) === 0) {
      const found = out[0] ?? 0;
      this.owned.set(key, found);
      this.ov.hide(found);
      return found;
    }
    if (e !== 0) throw new Error(`创建悬浮窗口 ${key} 失败 ${e}`);
    const made = out[0] ?? 0;
    this.owned.set(key, made);
    return made;
  }

  // 销毁一个悬浮窗口；销毁成了才从自己占着的键里拿掉
  destroy(h: Handle): void {
    if (this.ov.destroy(h) !== 0) return;
    this.spots.delete(h);
    for (const [key, handle] of this.owned) if (handle === h) this.owned.delete(key);
  }
  show(h: Handle): boolean { return this.ov.show(h) === 0; }
  hide(h: Handle): boolean { return this.ov.hide(h) === 0; }
  setWidth(h: Handle, meters: number): void { this.ov.width(h, meters); }
  setSortOrder(h: Handle, order: number): void { this.ov.sortOrder(h, order); }
  // 贴一张 RGBA 图像(像素直接交给 SteamVR)；返回错误码，0 = 成功
  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number { return this.ov.raw(h, rgba, width, height, RGBA_BYTES); }
  setTexture(h: Handle, d3dTexture: unknown): void { this.ov.texture(h, { handle: d3dTexture, eType: TEXTURE_DIRECTX, eColorSpace: 0 }); }

  // 悬浮窗口放在面板空间里的 mat；跟着游玩空间时记下来，基准定了、换了时照它重新放
  place(h: Handle, mat: Mat34): void {
    if (this.follow) this.spots.set(h, mat);
    if (this.toRaw) this.ov.setTransform(h, ORIGIN_RAW, { m: mul(this.toRaw, mat) });
    else this.ov.setTransform(h, ORIGIN_STANDING, { m: mat });
  }

  placeOn(h: Handle, device: number, mat: Mat34): void {
    this.spots.delete(h);
    this.ov.setTransformRelative(h, device, { m: mat });
  }

  // 射线和悬浮窗口求交；命中返回原始 UV(OpenVR：v=0 在下)和交点。基准定了时射线换到原始空间里问，
  // 交点用射线和 SteamVR 给的距离算(dir 要是单位向量)
  intersect(h: Handle, source: readonly number[], dir: readonly number[]): { u: number; v: number; point: Vec3 } | null {
    const r: Record<string, unknown> = {};
    const { toRaw } = this;
    const params = toRaw
      ? { vSource: { v: applyPoint(toRaw, source) }, vDirection: { v: applyDir(toRaw, dir) }, eOrigin: ORIGIN_RAW }
      : { vSource: { v: source }, vDirection: { v: dir }, eOrigin: ORIGIN_STANDING };
    if (!this.ov.intersect(h, params, r)) return null;
    const uv = (r['vUVs'] as { v: number[] }).v;
    const u = uv[0] ?? -1;
    const v = uv[1] ?? -1;
    if (toRaw) {
      const far = Number(r['fDistance'] ?? 0);
      return { u, v, point: [(source[0] ?? 0) + (dir[0] ?? 0) * far, (source[1] ?? 0) + (dir[1] ?? 0) * far, (source[2] ?? 0) + (dir[2] ?? 0) * far] };
    }
    const p = (r['vPoint'] as { v: number[] }).v;
    return { u, v, point: [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0] };
  }

  // ---------- 输入 ----------

  setManifest(file: string): number { return this.inp.manifest(file); }

  handle(kind: 'set' | 'action' | 'source', name: string): Handle {
    const out: Handle[] = [0];
    const f = kind === 'set' ? this.inp.setHandle : kind === 'action' ? this.inp.actionHandle : this.inp.sourceHandle;
    const e = f(name, out);
    if (e !== 0) throw new Error(`获取 ${name} 句柄失败 ${e}`);
    return out[0] ?? 0;
  }

  activate(set: Handle, priority: number): void {
    this.inp.update({ ulActionSet: set, ulRestrictedToDevice: 0, ulSecondaryActionSet: 0, unPadding: 0, nPriority: priority }, SIZE.actionSet, 1);
  }

  // 数字动作在某只手上的状态
  button(action: Handle, device: Handle): { down: boolean; changed: boolean } {
    const d: Record<string, unknown> = {};
    if (this.inp.digital(action, d, SIZE.digital, device) !== 0 || !d['bActive']) return { down: false, changed: false };
    return { down: d['bState'] === true, changed: d['bChanged'] === true };
  }

  // 设备的模型名和模型里 "tip" 组件相对手柄的变换；读不到模型名时不取组件
  tip(index: number, source: Handle): Tip {
    const model = this.renderModelName(index);
    if (!model) return { model, mat: null };
    const out: Record<string, unknown> = {};
    if (!this.component(model, 'tip', source, { bScrollWheelVisible: false }, out)) return { model, mat: null };
    return { model, mat: ((out['mTrackingToComponentLocal'] as { m: number[] }).m) as Mat34 };
  }

  // ---------- 应用注册 ----------

  // 首次运行时将应用注册到 SteamVR 并设为随 SteamVR 启动
  register(manifest: string, key: string): void {
    if (this.apps.installed(key)) return;
    if (this.apps.add(manifest, false) === 0) this.apps.autoLaunch(key, true);
  }
}
