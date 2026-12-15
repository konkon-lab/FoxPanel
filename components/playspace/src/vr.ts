// SteamVR 的原生实现(koffi 调程序目录 vendor/openvr/openvr_api.dll)：只封装组件用到的方法。
// 连接：以悬浮窗口应用类型初始化，临时登记本组件的应用清单，将本进程标识为该应用键，再设置动作清单——
// 与显示方为同一可执行文件，若不标识，SteamVR 会将两个进程视为同一应用。

import koffi from 'koffi';
import {
  IVRApplications_METHODS, IVRApplications_VERSION, IVRChaperoneSetup_METHODS, IVRChaperoneSetup_VERSION,
  IVRInput_METHODS, IVRInput_VERSION, IVRSystem_METHODS, IVRSystem_VERSION,
} from '../../_shared/openvr/fntables.ts';
import { IDENTITY, invert, isRigid, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import { loadLib, struct } from '../../_shared/ffi.ts';
import { FnTable, type Table } from '../../_shared/openvr/table.ts';
import { isObject } from '../../_shared/util.ts';
import type { ConnectOptions, Handle, Pose, SpaceBackend, SpaceVr } from './api.ts';
import type { Quad } from './space.ts';

// ---------- 结构体(按 openvr_capi.h，Windows 下自然对齐)；函数原型里按名字引用 ----------

const HmdMatrix34 = struct('HmdMatrix34_t', { m: koffi.array('float', 12) });
const HmdVector3 = struct('HmdVector3_t', { v: koffi.array('float', 3) });
const HmdQuad = struct('HmdQuad_t', { vCorners: koffi.array(HmdVector3, 4) });
const TrackedDevicePose = struct('TrackedDevicePose_t', {
  mDeviceToAbsoluteTracking: HmdMatrix34, vVelocity: HmdVector3, vAngularVelocity: HmdVector3,
  eTrackingResult: 'int', bPoseIsValid: 'bool', bDeviceIsConnected: 'bool',
});
const DigitalActionData = struct('InputDigitalActionData_t', {
  bActive: 'bool', activeOrigin: 'uint64', bState: 'bool', bChanged: 'bool', fUpdateTime: 'float',
});
const ActiveActionSet = struct('VRActiveActionSet_t', {
  ulActionSet: 'uint64', ulRestrictedToDevice: 'uint64', ulSecondaryActionSet: 'uint64', unPadding: 'uint32', nPriority: 'int32',
});
const VREvent = struct('VREvent_t', { eventType: 'uint32', trackedDeviceIndex: 'uint32', eventAgeSeconds: 'float', data: koffi.array('uint64', 6) });

// 结构体的字节数(原生调用要传)
const SIZE = {
  digital: koffi.sizeof(DigitalActionData), actionSet: koffi.sizeof(ActiveActionSet), event: koffi.sizeof(VREvent),
  pose: koffi.sizeof(TrackedDevicePose), quad: koffi.sizeof(HmdQuad),
};

// openvr_capi.h 里的常量(test/vr-abi.test.ts 拿它们和头文件核对)
export const APP_OVERLAY = 2;              // EVRApplicationType：悬浮窗口应用
export const APP_BACKGROUND = 3;           // EVRApplicationType：后台应用，不会启动 SteamVR，未运行时初始化失败
export const ORIGIN_RAW = 2;               // ETrackingUniverseOrigin：驱动的原始空间
export const MAX_DEVICES = 64;             // k_unMaxTrackedDeviceCount
export const HMD_DEVICE = 0;               // k_unTrackedDeviceIndex_Hmd
export const ROLE_LEFT = 1;                // ETrackedControllerRole：左手
export const ROLE_RIGHT = 2;               // ETrackedControllerRole：右手
export const EVENT_QUIT = 700;             // EVREventType：SteamVR 正在退出
export const EVENT_UNIVERSE_CHANGED = 801; // EVREventType：安全边界的数据换成了另一个追踪空间的
export const EVENT_ROOM_SETUP = 807;       // EVREventType：房间设置已写入配置
export const EVENT_STANDING_RESET = 808;   // EVREventType：站立空间的原点已重置(重新居中)
export const PROP_UNIVERSE_ID = 2004;      // ETrackedDeviceProperty：头显当前的追踪空间编号(uint64)
export const TRACKING_OK = 200;            // ETrackingResult：追踪正常
export const CONFIG_LIVE = 1;              // EChaperoneConfigFile：生效的配置

const EVENTS_MAX = 64;          // 一帧最多取的事件数

interface RawPose { mDeviceToAbsoluteTracking: { m: number[] }; eTrackingResult: number; bPoseIsValid: boolean; bDeviceIsConnected: boolean }

// 手写的函数原型(koffi 声明)：接口 → 函数表里的方法名 → 声明。test/vr-abi.test.ts 拿它们和 openvr_capi.h 核对
export const PROTOS = {
  IVRSystem: {
    GetDeviceToAbsoluteTrackingPose: 'void __stdcall vrGetPoses(int origin, float predict, void *poses, uint32 count)',
    GetRawZeroPoseToStandingAbsoluteTrackingPose: 'HmdMatrix34_t __stdcall vrRawToStanding()',
    GetTrackedDeviceIndexForControllerRole: 'uint32 __stdcall vrRoleIndex(int role)',
    GetUint64TrackedDeviceProperty: 'uint64 __stdcall vrUint64Prop(uint32 dev, int prop, _Out_ int *err)',
    PollNextEvent: 'bool __stdcall vrPollEvent(_Out_ VREvent_t *ev, uint32 size)',
  },
  IVRInput: {
    SetActionManifestPath: 'int __stdcall vrSetManifest(const char *path)',
    GetActionSetHandle: 'int __stdcall vrActionSet(const char *name, _Out_ uint64 *h)',
    GetActionHandle: 'int __stdcall vrAction(const char *name, _Out_ uint64 *h)',
    GetInputSourceHandle: 'int __stdcall vrSource(const char *path, _Out_ uint64 *h)',
    UpdateActionState: 'int __stdcall vrUpdate(const VRActiveActionSet_t *sets, uint32 size, uint32 count)',
    GetDigitalActionData: 'int __stdcall vrDigital(uint64 action, _Out_ InputDigitalActionData_t *d, uint32 size, uint64 device)',
  },
  IVRApplications: {
    AddApplicationManifest: 'int __stdcall vrAddManifest(const char *path, bool temp)',
    IdentifyApplication: 'int __stdcall vrIdentify(uint32 pid, const char *key)',
  },
  IVRChaperoneSetup: {
    CommitWorkingCopy: 'bool __stdcall vrCommit(int file)',
    RevertWorkingCopy: 'void __stdcall vrRevert()',
    GetWorkingCollisionBoundsInfo: 'bool __stdcall vrGetBounds(void *quads, _Inout_ uint32 *count)',
    GetWorkingStandingZeroPoseToRawTrackingPose: 'bool __stdcall vrGetStanding(_Out_ HmdMatrix34_t *m)',
    SetWorkingCollisionBoundsInfo: 'void __stdcall vrSetBounds(void *quads, uint32 count)',
    SetWorkingStandingZeroPoseToRawTrackingPose: 'void __stdcall vrSetStanding(const HmdMatrix34_t *m)',
    ShowWorkingSetPreview: 'void __stdcall vrShowPreview()',
    HideWorkingSetPreview: 'void __stdcall vrHidePreview()',
  },
} as const;

// openvr_api.dll 入口函数的声明(koffi)，键是导出名
export const ENTRY_PROTOS = {
  VR_IsRuntimeInstalled: 'bool __cdecl VR_IsRuntimeInstalled()',
  VR_InitInternal2: 'intptr __cdecl VR_InitInternal2(_Out_ int *err, int type, const char *info)',
  VR_ShutdownInternal: 'void __cdecl VR_ShutdownInternal()',
  VR_GetGenericInterface: 'void * __cdecl VR_GetGenericInterface(const char *name, _Out_ int *err)',
} as const;

export interface SpaceTables {
  system: Table<keyof typeof PROTOS.IVRSystem>;
  input: Table<keyof typeof PROTOS.IVRInput>;
  applications: Table<keyof typeof PROTOS.IVRApplications>;
  chaperone: Table<keyof typeof PROTOS.IVRChaperoneSetup>;
}

let dllPath = '';
// openvr_api.dll 的位置；连接前设好
export function useOpenVrDll(file: string): void {
  dllPath = file;
}

interface Entry {
  installed(): boolean;
  init(err: number[], type: number, info: null): unknown;
  shutdown(): void;
  getInterface(name: string, err: number[]): unknown;
}
let entry: Entry | null = null;
// 入口函数在首次用到时绑定
function api(): Entry {
  if (entry) return entry;
  const lib = loadLib(dllPath);
  entry = {
    installed: lib.func(ENTRY_PROTOS.VR_IsRuntimeInstalled) as Entry['installed'],
    init: lib.func(ENTRY_PROTOS.VR_InitInternal2) as Entry['init'],
    shutdown: lib.func(ENTRY_PROTOS.VR_ShutdownInternal) as Entry['shutdown'],
    getInterface: lib.func(ENTRY_PROTOS.VR_GetGenericInterface) as Entry['getInterface'],
  };
  return entry;
}

// 已安装 SteamVR 且正在运行(以后台应用类型尝试初始化，不会启动 SteamVR)
export function steamVrRunning(): boolean {
  const { installed, init, shutdown } = api();
  const err = [0];
  if (installed()) init(err, APP_BACKGROUND, null);
  else err[0] = -1;
  if (err[0] !== 0) return false;
  shutdown();
  return true;
}

// 将结构体中的 3×4 矩阵收窄为刚体变换；不是刚体变换时为 null
function matrixOf(raw: unknown): Mat34 | null {
  const m = isObject(raw) ? raw['m'] : null;
  if (!Array.isArray(m) && !(m instanceof Float32Array)) return null;
  const list = Array.from(m as ArrayLike<unknown>, Number);
  return isRigid(list) ? list : null;
}

const vec = (raw: unknown): Vec3 => {
  const v = isObject(raw) ? raw['v'] : null;
  const list = Array.isArray(v) || v instanceof Float32Array ? Array.from(v as ArrayLike<unknown>, Number) : [];
  return [list[0] ?? 0, list[1] ?? 0, list[2] ?? 0];
};

// 为 count 面墙分配内存供 use 使用，使用后释放(koffi.alloc 返回裸指针，不随垃圾回收释放)
function withQuads<T>(count: number, use: (buf: unknown) => T): T {
  const buf: unknown = koffi.alloc(HmdQuad, count);
  try {
    return use(buf);
  } finally {
    koffi.free(buf);
  }
}

const NO_POSE: Pose = { valid: false, mat: IDENTITY };

export class OpenVrSpace implements SpaceVr {
  // 连接 SteamVR；初始化或取函数表失败时抛出(取函数表失败时结束已经做完的初始化)。登记应用清单、标识应用键、设置动作清单失败时仅记录警告
  static connect(options: ConnectOptions): OpenVrSpace {
    const { init, shutdown, getInterface } = api();
    const err = [0];
    init(err, APP_OVERLAY, null);
    if (err[0] !== 0) throw new Error(`SteamVR 初始化失败 ${err[0]}`);
    const table = (version: string): unknown => {
      const e = [0];
      const p = getInterface(`FnTable:${version}`, e);
      if (e[0] !== 0 || !p) throw new Error(`无法获取 ${version}(${e[0]})`);
      return p;
    };
    let vr: OpenVrSpace;
    try {
      vr = new OpenVrSpace({
        system: new FnTable(table(IVRSystem_VERSION), IVRSystem_METHODS, PROTOS.IVRSystem),
        input: new FnTable(table(IVRInput_VERSION), IVRInput_METHODS, PROTOS.IVRInput),
        applications: new FnTable(table(IVRApplications_VERSION), IVRApplications_METHODS, PROTOS.IVRApplications),
        chaperone: new FnTable(table(IVRChaperoneSetup_VERSION), IVRChaperoneSetup_METHODS, PROTOS.IVRChaperoneSetup),
      });
    } catch (e) {
      shutdown();
      throw e;
    }
    vr.identify(options);
    return vr;
  }

  private poseBuf: unknown;            // 全部设备的姿态；断开时释放，之后是 null
  private readonly close: () => void;  // 结束和 SteamVR 的连接
  private readonly sys: {
    poses: (origin: number, predict: number, buf: unknown, count: number) => void;
    rawToStanding: () => unknown;
    roleIndex: (role: number) => number;
    uint64Prop: (dev: number, prop: number, err: number[]) => unknown;
    pollEvent: (ev: Record<string, unknown>, size: number) => boolean;
  };
  private readonly inp: {
    manifest: (path: string) => number;
    setHandle: (name: string, out: Handle[]) => number;
    actionHandle: (name: string, out: Handle[]) => number;
    sourceHandle: (name: string, out: Handle[]) => number;
    update: (sets: object, size: number, count: number) => number;
    digital: (action: Handle, out: Record<string, unknown>, size: number, device: Handle) => number;
  };
  private readonly apps: { add: (path: string, temp: boolean) => number; identify: (pid: number, key: string) => number };
  private readonly chap: {
    commit: (file: number) => boolean;
    revert: () => void;
    getBounds: (quads: unknown, count: number[]) => boolean;
    getStanding: (out: Record<string, unknown>) => boolean;
    setBounds: (quads: unknown, count: number) => void;
    setStanding: (m: object) => void;
    show: () => void;
    hide: () => void;
  };

  constructor(t: SpaceTables, close: () => void = () => api().shutdown()) {
    this.close = close;
    const s = t.system;
    this.sys = {
      poses: s.fn('GetDeviceToAbsoluteTrackingPose'),
      rawToStanding: s.fn('GetRawZeroPoseToStandingAbsoluteTrackingPose'),
      roleIndex: s.fn('GetTrackedDeviceIndexForControllerRole'),
      uint64Prop: s.fn('GetUint64TrackedDeviceProperty'),
      pollEvent: s.fn('PollNextEvent'),
    };
    const i = t.input;
    this.inp = {
      manifest: i.fn('SetActionManifestPath'),
      setHandle: i.fn('GetActionSetHandle'),
      actionHandle: i.fn('GetActionHandle'),
      sourceHandle: i.fn('GetInputSourceHandle'),
      update: i.fn('UpdateActionState'),
      digital: i.fn('GetDigitalActionData'),
    };
    this.apps = { add: t.applications.fn('AddApplicationManifest'), identify: t.applications.fn('IdentifyApplication') };
    const c = t.chaperone;
    this.chap = {
      commit: c.fn('CommitWorkingCopy'),
      revert: c.fn('RevertWorkingCopy'),
      getBounds: c.fn('GetWorkingCollisionBoundsInfo'),
      getStanding: c.fn('GetWorkingStandingZeroPoseToRawTrackingPose'),
      setBounds: c.fn('SetWorkingCollisionBoundsInfo'),
      setStanding: c.fn('SetWorkingStandingZeroPoseToRawTrackingPose'),
      show: c.fn('ShowWorkingSetPreview'),
      hide: c.fn('HideWorkingSetPreview'),
    };
    this.poseBuf = koffi.alloc(TrackedDevicePose, MAX_DEVICES);   // 放在最后：取函数失败时没有内存要释放
  }

  // 临时登记应用清单(不留在 SteamVR 里)，把本进程认作清单里的应用键，再设动作清单
  private identify(options: ConnectOptions): void {
    const added = this.apps.add(options.appManifest, true);
    if (added !== 0) options.log(`vr: cannot add the app manifest (${added})`, 'warn');
    const known = this.apps.identify(process.pid, options.appKey);
    if (known !== 0) options.log(`vr: cannot identify as ${options.appKey} (${known})`, 'warn');
    const set = this.inp.manifest(options.actionManifest);
    if (set !== 0) options.log(`vr: cannot set the action manifest (${set})`, 'warn');
  }

  shutdown(): void {
    if (this.poseBuf) koffi.free(this.poseBuf);
    this.poseBuf = null;
    this.close();
  }

  // 断开后没有姿态，断开前给出的读取函数也一样
  poses(): (index: number) => Pose {
    if (!this.poseBuf) return () => NO_POSE;
    this.sys.poses(ORIGIN_RAW, 0, this.poseBuf, MAX_DEVICES);
    return index => {
      if (!this.poseBuf || index < 0 || index >= MAX_DEVICES) return NO_POSE;
      const p = koffi.decode(this.poseBuf, index * SIZE.pose, TrackedDevicePose) as RawPose;
      const valid = p.bPoseIsValid && p.bDeviceIsConnected && p.eTrackingResult === TRACKING_OK;
      return { valid, mat: Array.from(p.mDeviceToAbsoluteTracking.m) as Mat34 };
    };
  }

  roleIndex(role: number): number {
    return this.sys.roleIndex(role);
  }

  universeId(): bigint {
    const err = [0];
    const v = this.sys.uint64Prop(HMD_DEVICE, PROP_UNIVERSE_ID, err);
    if (err[0] !== 0) return 0n;
    if (typeof v === 'bigint') return v;
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? BigInt(v) : 0n;
  }

  events(): number[] {
    const types: number[] = [];
    for (let k = 0; k < EVENTS_MAX; k++) {
      const ev: Record<string, unknown> = {};
      if (!this.sys.pollEvent(ev, SIZE.event)) break;
      types.push(Number(ev['eventType'] ?? 0));
    }
    return types;
  }

  handle(kind: 'set' | 'action' | 'source', name: string): Handle {
    const out: Handle[] = [0];
    const f = kind === 'set' ? this.inp.setHandle : kind === 'action' ? this.inp.actionHandle : this.inp.sourceHandle;
    const e = f(name, out);
    if (e !== 0) throw new Error(`获取 ${name} 句柄失败 ${e}`);
    return out[0] ?? 0;
  }

  activate(set: Handle): void {
    this.inp.update({ ulActionSet: set, ulRestrictedToDevice: 0, ulSecondaryActionSet: 0, unPadding: 0, nPriority: 0 }, SIZE.actionSet, 1);
  }

  button(action: Handle, device: Handle): boolean {
    const d: Record<string, unknown> = {};
    return this.inp.digital(action, d, SIZE.digital, device) === 0 && d['bActive'] === true && d['bState'] === true;
  }

  revert(): void {
    this.chap.revert();
  }

  // 工作副本中不存在(该追踪空间未进行房间设置)时，使用当前生效的原始空间到站立空间变换的逆
  standing(): Mat34 | null {
    const out: Record<string, unknown> = {};
    const kept = this.chap.getStanding(out) ? matrixOf(out) : null;
    if (kept) return kept;
    const live = matrixOf(this.sys.rawToStanding());
    return live ? invert(live) : null;
  }

  bounds(): Quad[] {
    const count = [0];
    this.chap.getBounds(null, count);
    const n = count[0] ?? 0;
    if (n <= 0) return [];
    return withQuads(n, buf => {
      if (!this.chap.getBounds(buf, count)) return [];
      const got = Math.min(n, count[0] ?? 0);
      const quads: Quad[] = [];
      for (let k = 0; k < got; k++) {
        const q = koffi.decode(buf, k * SIZE.quad, HmdQuad) as { vCorners: unknown[] };
        quads.push([vec(q.vCorners[0]), vec(q.vCorners[1]), vec(q.vCorners[2]), vec(q.vCorners[3])]);
      }
      return quads;
    });
  }

  setStanding(m: Mat34): void {
    this.chap.setStanding({ m: [...m] });
  }

  setBounds(quads: readonly Quad[]): void {
    if (quads.length === 0) return this.chap.setBounds(null, 0);
    withQuads(quads.length, buf => {
      quads.forEach((q, k) => koffi.encode(buf, k * SIZE.quad, HmdQuad, { vCorners: q.map(c => ({ v: [...c] })) }));
      this.chap.setBounds(buf, quads.length);
    });
  }

  showPreview(): void { this.chap.show(); }
  hidePreview(): void { this.chap.hide(); }
  commit(): boolean { return this.chap.commit(CONFIG_LIVE); }
}

// 原生的探测和连接方式
export const NATIVE: SpaceBackend = {
  running: () => steamVrRunning(),
  connect: options => OpenVrSpace.connect(options),
};
