// 显示方和 SteamVR 的一次连接：components/_shared/openvr/base.ts 的公共部分之上，加面板空间、手柄模型里的指尖、应用登记。
// 面板空间(姿态、悬浮窗口的位置、射线共用的坐标系)有两种：
// 不随游玩空间移动时即为站立空间，姿态、位置、射线原样传给 SteamVR。
// 随游玩空间移动时为确定基准时刻的站立空间：基准 = 该时刻原始空间到站立空间的变换；之后设备的姿态按原始空间取、乘上基准，
// 悬浮窗口的位置和射线乘上基准的逆、按原始空间交给 SteamVR。别的程序挪动游玩空间改的是原始空间到站立空间的变换，
// 原始空间里的设备姿态不变，悬浮窗口和射线又是按原始空间给的，所以面板空间留在真实房间里，悬浮窗口不每帧重新放。
// 基准在头显的姿态有效的那一帧定下；头显的追踪空间编号换了(原始空间换了一个)时重新定。

import koffi from 'koffi';
import type { Handle, Pose } from '../../_shared/openvr/api.ts';
import { OpenVrBase } from '../../_shared/openvr/base.ts';
import { closeOpenVr, openTables, runtimeRunning } from '../../_shared/openvr/entry.ts';
import { applyDir, applyPoint, distance, IDENTITY, invert, mul, position, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import type { Tables } from '../../_shared/openvr/protos.ts';
import {
  EVENT_QUIT, HMD_DEVICE, matrixOf, MAX_DEVICES, ORIGIN_RAW, ORIGIN_STANDING, PROP_MODEL_NUMBER, PROP_RENDER_MODEL, PROP_UNIVERSE_ID, SIZE, TrackedDevicePose, type RawPose,
} from '../../_shared/openvr/structs.ts';
import { levelBetween } from './geometry.ts';
import type { Axis, ConnectOptions, Tip, Vr } from './api.ts';

const MODEL_NAME_BYTES = 1024;        // 读设备型号和模型名的缓冲大小(字节)
const PULSE_HZ = 160;                 // 手柄振动的频率(Hz)

// OpenVR 用到的五个接口的函数表
export type VrTables = Pick<Tables, 'system' | 'overlay' | 'input' | 'applications' | 'renderModels'>;

// 随游玩空间移动时的基准：确定时头显所在的追踪空间(编号，0 = 未知)及原始空间到面板空间的变换
export interface SpaceMemory {
  id: bigint;
  base: Mat34 | null;
}
// 本进程最近一次连接确定的基准：重新连接(组件重新加载、断开重连)且追踪空间未变时沿用，避免面板位置跳变。
// 收到 SteamVR 的退出事件、检测到 SteamVR 未运行、以不随游玩空间移动的方式连接时清除
const SPACE: SpaceMemory = { id: 0n, base: null };

// 清除为下一次连接保留的基准
function forget(kept: SpaceMemory): void {
  kept.id = 0n;
  kept.base = null;
}

// 已安装 SteamVR 且 vrserver 正在运行；未运行时清除保留的基准
export function steamVrRunning(): boolean {
  if (runtimeRunning()) return true;
  forget(SPACE);
  return false;
}

export interface OpenVrOptions extends ConnectOptions {
  kept?: SpaceMemory;   // 基准的存放位置，未指定时存于本模块
}

export class OpenVR extends OpenVrBase implements Vr {
  // 以悬浮窗口应用身份连接 SteamVR；失败时抛出带错误码的 Error，创建失败时结束已完成的初始化
  static connect(options: ConnectOptions): OpenVR {
    const tables = openTables(['system', 'overlay', 'input', 'applications', 'renderModels']);
    try {
      return new OpenVR(tables, options);
    } catch (e) {
      closeOpenVr();
      throw e;
    }
  }

  private readonly probeBuf: unknown = koffi.alloc(TrackedDevicePose, 1);   // 定基准时另取一次头显的姿态用
  private readonly follow: boolean;                      // 面板空间跟着游玩空间
  private readonly log: ConnectOptions['log'];
  private readonly kept: SpaceMemory;
  private base: Mat34 | null = null;                     // 基准：原始空间 → 面板空间；尚未确定时为 null，期间面板空间即站立空间
  private toRaw: Mat34 | null = null;                    // 基准的逆：面板空间 → 原始空间
  private universe = 0n;                                 // 基准是在哪个追踪空间里定的(编号)，0 = 不知道
  private baseFailed = false;                            // 已记录无法确定基准的日志
  private readonly spots = new Map<Handle, Mat34>();     // 随游玩空间移动时，各悬浮窗口最近一次在面板空间中的位置(附着于设备的不在其中)
  private readonly apps: { add: (p: string, temp: boolean) => number; installed: (k: string) => boolean; autoLaunch: (k: string, on: boolean) => number };
  private readonly component: (model: string, comp: string, device: Handle, mode: object, out: Record<string, unknown>) => boolean;

  // 从各接口的函数表里取出用到的函数；连接 SteamVR 用 OpenVR.connect()
  constructor(tables: VrTables, options: OpenVrOptions) {
    super(tables);
    this.follow = options.follow;
    this.log = options.log;
    this.kept = options.kept ?? SPACE;
    // 不随游玩空间移动的连接按站立空间放置面板，保留的基准与布局中的位置不一致
    if (!this.follow) forget(this.kept);
    const a = tables.applications;
    this.apps = {
      add: a.fn('AddApplicationManifest'),
      installed: a.fn('IsApplicationInstalled'),
      autoLaunch: a.fn('SetApplicationAutoLaunch'),
    };
    this.component = tables.renderModels.fn('GetComponentStateForDevicePath');
  }

  override shutdown(): void {
    this.spots.clear();
    super.shutdown();
  }

  // ---------- 系统 ----------

  // 头显的型号，无法读取时为空串
  headset(): string {
    const buf = Buffer.alloc(MODEL_NAME_BYTES);
    const err = [0];
    const n = this.sys.stringProp(HMD_DEVICE, PROP_MODEL_NUMBER, buf, buf.length, err);
    return err[0] === 0 && n > 1 && n <= buf.length ? buf.toString('utf8', 0, n - 1) : '';
  }

  // 当前所有设备在面板空间里的姿态，按设备序号取。随游玩空间移动时：尚未确定基准且头显姿态有效时确定基准；
  // 已确定时按原始空间读取并乘以基准(姿态无效的设备所保留的旧矩阵同样处理)，头显追踪空间编号变化时重新确定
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

  // 头显当前的追踪空间编号；无法读取或不存在时为 0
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
  // 基准按顺序获取：first(本次连接首次确定)且本进程上次连接在同一追踪空间中已确定过时，沿用该基准；
  // SteamVR 给的原始空间到站立空间的变换(是刚体变换才用)；头显在站立空间和原始空间里的两个姿态之间的变换。
  // 确定后按原始空间重新放置已记录的悬浮窗口。均无法获取时不确定基准(日志仅记录一次)，已确定的基准保持不变，返回 false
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
    // 头显按基准算出的位置和它在站立空间里的位置差多少(米)：确定基准时若游玩空间正在移动则不为 0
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

  // 取出所有待处理事件的类型；SteamVR 正在退出时清除为下一次连接保留的基准
  override events(): number[] {
    const types = super.events();
    if (types.includes(EVENT_QUIT)) forget(this.kept);
    return types;
  }

  // ---------- 悬浮窗口 ----------

  // 销毁一个悬浮窗口；销毁成功后才从本进程占用的键中移除
  override destroy(h: Handle): void {
    if (this.ov.destroy(h) !== 0) return;
    this.spots.delete(h);
    for (const [key, handle] of this.owned) if (handle === h) this.owned.delete(key);
  }

  setBounds(h: Handle, left: number, top: number, right: number, bottom: number): void {
    this.ov.bounds(h, { uMin: left, vMin: top, uMax: right, vMax: bottom });
  }

  // 悬浮窗口在面板空间中的位置 mat；随游玩空间移动时予以记录，基准确定或变化时据此重新放置
  place(h: Handle, mat: Mat34): void {
    if (this.follow) this.spots.set(h, mat);
    if (this.toRaw) this.ov.setTransform(h, ORIGIN_RAW, { m: mul(this.toRaw, mat) });
    else this.ov.setTransform(h, ORIGIN_STANDING, { m: mat });
  }

  placeOn(h: Handle, device: number, mat: Mat34): void {
    this.spots.delete(h);
    this.ov.setTransformRelative(h, device, { m: mat });
  }

  // 射线和悬浮窗口求交；命中返回原始 UV(OpenVR：v=0 在下)和交点。基准已确定时将射线转换到原始空间后查询，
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

  // 二维动作在某只手上的值；读取失败或动作未激活时为 (0, 0)
  vector(action: Handle, device: Handle): Axis {
    const d: Record<string, unknown> = {};
    if (this.inp.analog(action, d, SIZE.analog, device) !== 0 || !d['bActive']) return { x: 0, y: 0 };
    return { x: Number(d['x'] ?? 0), y: Number(d['y'] ?? 0) };
  }

  pulse(action: Handle, device: Handle, seconds: number, strength: number): void { this.inp.haptic(action, 0, seconds, PULSE_HZ, strength, device); }

  dashboard(): boolean { return this.ov.dashboard(); }

  openBindings(key: string, set: Handle): number { return this.inp.bindings(key, set, 0, true); }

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
