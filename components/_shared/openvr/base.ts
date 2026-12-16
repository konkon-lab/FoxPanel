// 和 SteamVR 的一次连接里各悬浮窗口应用都用到的部分：设备姿态、事件、悬浮窗口、动作。
// 各方法是对函数表中对应项的薄封装；连接用 entry.ts 的 openTables，结束用 shutdown()。

import koffi from 'koffi';
import { closeOpenVr } from './entry.ts';
import { IDENTITY, type Mat34 } from './mat.ts';
import type { Tables } from './protos.ts';
import {
  DEFAULT_HZ, EVENTS_MAX, FLAG_PREMULTIPLIED, MAX_DEVICES, OVERLAY_KEY_IN_USE, PROP_DISPLAY_FREQUENCY, RGBA_BYTES, SIZE, TEXTURE_DIRECTX, TrackedDevicePose, type RawPose,
} from './structs.ts';

// 悬浮窗口、动作、动作集、输入源的句柄(uint64；小的数是 number，大的是 bigint)
export type Handle = number | bigint;

// 一个设备的姿态
export interface Pose {
  valid: boolean;   // 姿态有效且设备连着
  mat: Mat34;       // 行主序 3×4
}

// 数字动作在一只手上的状态：down 是按着，changed 是和上一次更新动作集时不同
export interface Button {
  down: boolean;
  changed: boolean;
}

// IVRSystem 里用到的函数
export function bindSystem(t: Tables['system']) {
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

// IVROverlay 里用到的函数
export function bindOverlay(t: Tables['overlay']) {
  return {
    find: t.fn<[string, Handle[]], number>('FindOverlay'),
    create: t.fn<[string, string, Handle[]], number>('CreateOverlay'),
    destroy: t.fn<[Handle], number>('DestroyOverlay'),
    show: t.fn<[Handle], number>('ShowOverlay'),
    hide: t.fn<[Handle], number>('HideOverlay'),
    width: t.fn<[Handle, number], number>('SetOverlayWidthInMeters'),
    sortOrder: t.fn<[Handle, number], number>('SetOverlaySortOrder'),
    flag: t.fn<[Handle, number, boolean], number>('SetOverlayFlag'),
    raw: t.fn<[Handle, Uint8Array, number, number, number], number>('SetOverlayRaw'),
    texture: t.fn<[Handle, object], number>('SetOverlayTexture'),
    bounds: t.fn<[Handle, object], number>('SetOverlayTextureBounds'),
    setTransform: t.fn<[Handle, number, object], number>('SetOverlayTransformAbsolute'),
    setTransformRelative: t.fn<[Handle, number, object], number>('SetOverlayTransformTrackedDeviceRelative'),
    intersect: t.fn<[Handle, object, Record<string, unknown>], boolean>('ComputeOverlayIntersection'),
    dashboard: t.fn<[], boolean>('IsDashboardVisible'),
  };
}

// IVRInput 里用到的函数
export function bindInput(t: Tables['input']) {
  return {
    manifest: t.fn<[string], number>('SetActionManifestPath'),
    setHandle: t.fn<[string, Handle[]], number>('GetActionSetHandle'),
    actionHandle: t.fn<[string, Handle[]], number>('GetActionHandle'),
    sourceHandle: t.fn<[string, Handle[]], number>('GetInputSourceHandle'),
    update: t.fn<[object, number, number], number>('UpdateActionState'),
    digital: t.fn<[Handle, Record<string, unknown>, number, Handle], number>('GetDigitalActionData'),
    analog: t.fn<[Handle, Record<string, unknown>, number, Handle], number>('GetAnalogActionData'),
    haptic: t.fn<[Handle, number, number, number, number, Handle], number>('TriggerHapticVibrationAction'),
    bindings: t.fn<[string, Handle, Handle, boolean], number>('OpenBindingUI'),
  };
}

export class OpenVrBase {
  protected readonly poseBuf: unknown = koffi.alloc(TrackedDevicePose, MAX_DEVICES);
  protected readonly owned = new Map<string, Handle>();   // 本次连接中自行创建且尚未成功销毁的悬浮窗口：键 → 句柄
  protected readonly sys: ReturnType<typeof bindSystem>;
  protected readonly ov: ReturnType<typeof bindOverlay>;
  protected readonly inp: ReturnType<typeof bindInput>;

  // 从各接口的函数表里取出用到的函数
  constructor(tables: Pick<Tables, 'system' | 'overlay' | 'input'>) {
    this.sys = bindSystem(tables.system);
    this.ov = bindOverlay(tables.overlay);
    this.inp = bindInput(tables.input);
  }

  // 结束这次连接
  shutdown(): void {
    this.owned.clear();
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

  // 一只手(ROLE_LEFT / ROLE_RIGHT)的设备序号
  roleIndex(role: number): number {
    return this.sys.roleIndex(role);
  }

  // 取一次全部设备在 origin(ORIGIN_STANDING / ORIGIN_RAW)这个空间里的姿态，返回按设备序号读的函数；0 号是头显
  posesIn(origin: number): (index: number) => Pose {
    this.sys.poses(origin, 0, this.poseBuf, MAX_DEVICES);
    return index => {
      if (index < 0 || index >= MAX_DEVICES) return { valid: false, mat: IDENTITY };
      const p = koffi.decode(this.poseBuf, index * SIZE.pose, TrackedDevicePose) as RawPose;
      return { valid: p.bPoseIsValid && p.bDeviceIsConnected, mat: p.mDeviceToAbsoluteTracking.m as Mat34 };
    };
  }

  // 取出所有待处理事件的类型
  events(): number[] {
    const types: number[] = [];
    for (let k = 0; k < EVENTS_MAX; k++) {
      const ev: Record<string, unknown> = {};
      if (!this.sys.pollEvent(ev, SIZE.event)) break;
      types.push(Number(ev['eventType'] ?? 0));
    }
    return types;
  }

  // ---------- 悬浮窗口 ----------

  // 建一个悬浮窗口；键被本次连接中自行创建且未成功销毁的悬浮窗口占用时，复用该悬浮窗口并将其隐藏。
  // 键被其他程序占用时仍抛出异常，不操作该悬浮窗口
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

  // 销毁一个悬浮窗口；销毁成功后才从自有键中移除
  destroy(h: Handle): void {
    if (this.ov.destroy(h) !== 0) return;
    for (const [key, handle] of this.owned) if (handle === h) this.owned.delete(key);
  }
  show(h: Handle): boolean { return this.ov.show(h) === 0; }
  hide(h: Handle): boolean { return this.ov.hide(h) === 0; }
  setWidth(h: Handle, meters: number): void { this.ov.width(h, meters); }
  setSortOrder(h: Handle, order: number): void { this.ov.sortOrder(h, order); }
  // 贴一张 RGBA 图像(像素直接交给 SteamVR)；返回错误码，0 = 成功
  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number { return this.ov.raw(h, rgba, width, height, RGBA_BYTES); }
  // 贴一张 D3D11 纹理；返回错误码，0 = 成功
  setTexture(h: Handle, d3dTexture: unknown): number { return this.ov.texture(h, { handle: d3dTexture, eType: TEXTURE_DIRECTX, eColorSpace: 0 }); }
  // 告诉 SteamVR 这个悬浮窗口的纹理是预乘透明度的(页面提交的帧即为此格式)，以免半透明区域变暗
  setPremultiplied(h: Handle): void { this.ov.flag(h, FLAG_PREMULTIPLIED, true); }
  // 悬浮窗口在 origin 这个空间里的位置
  setTransform(h: Handle, origin: number, mat: Mat34): void { this.ov.setTransform(h, origin, { m: mat }); }

  // ---------- 输入 ----------

  // 设置动作清单(actions.json 的路径)；返回错误码，0 = 成功
  setManifest(file: string): number { return this.inp.manifest(file); }

  // 动作集、动作、输入源的句柄；取不到时抛出
  handle(kind: 'set' | 'action' | 'source', name: string): Handle {
    const out: Handle[] = [0];
    const f = kind === 'set' ? this.inp.setHandle : kind === 'action' ? this.inp.actionHandle : this.inp.sourceHandle;
    const e = f(name, out);
    if (e !== 0) throw new Error(`获取 ${name} 句柄失败 ${e}`);
    return out[0] ?? 0;
  }

  // 更新动作状态：激活一个动作集，priority 是它的输入优先级
  activate(set: Handle, priority: number): void {
    this.inp.update({ ulActionSet: set, ulRestrictedToDevice: 0, ulSecondaryActionSet: 0, unPadding: 0, nPriority: priority }, SIZE.actionSet, 1);
  }

  // 数字动作在某只手上的状态
  button(action: Handle, device: Handle): Button {
    const d: Record<string, unknown> = {};
    if (this.inp.digital(action, d, SIZE.digital, device) !== 0 || !d['bActive']) return { down: false, changed: false };
    return { down: d['bState'] === true, changed: d['bChanged'] === true };
  }

  // 一维模拟动作(vector1)在某只手上的值；读取失败或该手上未绑定对应按键时为 null
  axis(action: Handle, device: Handle): number | null {
    const d: Record<string, unknown> = {};
    if (this.inp.analog(action, d, SIZE.analog, device) !== 0 || !d['bActive']) return null;
    return Number(d['x']);
  }

  // 数字动作(digital)或一维模拟动作(analog)在某只手上的状态来自哪个按键：按键的句柄，同一个按键的一样；读取失败或未知时为 null
  origin(kind: 'digital' | 'analog', action: Handle, device: Handle): Handle | null {
    const d: Record<string, unknown> = {};
    const e = kind === 'digital' ? this.inp.digital(action, d, SIZE.digital, device) : this.inp.analog(action, d, SIZE.analog, device);
    if (e !== 0 || !d['bActive']) return null;
    return (d['activeOrigin'] as Handle | undefined) || null;
  }
}
