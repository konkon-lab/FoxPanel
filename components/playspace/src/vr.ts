// SteamVR 的原生声明(koffi，程序目录 vendor/openvr/openvr_api.dll)和运行检测：只包含组件用到的部分。

import koffi from 'koffi';
import { loadLib, struct } from '../../_shared/ffi.ts';

// ---------- 结构体(按 openvr_capi.h，Windows 下自然对齐)；函数原型里按名字引用 ----------

const HmdMatrix34 = struct('HmdMatrix34_t', { m: koffi.array('float', 12) });
const HmdVector3 = struct('HmdVector3_t', { v: koffi.array('float', 3) });
struct('HmdQuad_t', { vCorners: koffi.array(HmdVector3, 4) });
struct('TrackedDevicePose_t', {
  mDeviceToAbsoluteTracking: HmdMatrix34, vVelocity: HmdVector3, vAngularVelocity: HmdVector3,
  eTrackingResult: 'int', bPoseIsValid: 'bool', bDeviceIsConnected: 'bool',
});
struct('InputDigitalActionData_t', {
  bActive: 'bool', activeOrigin: 'uint64', bState: 'bool', bChanged: 'bool', fUpdateTime: 'float',
});
struct('VRActiveActionSet_t', {
  ulActionSet: 'uint64', ulRestrictedToDevice: 'uint64', ulSecondaryActionSet: 'uint64', unPadding: 'uint32', nPriority: 'int32',
});
struct('VREvent_t', { eventType: 'uint32', trackedDeviceIndex: 'uint32', eventAgeSeconds: 'float', data: koffi.array('uint64', 6) });

// openvr_capi.h 里的常量(test/vr-abi.test.ts 拿它们和头文件核对)
export const APP_OVERLAY = 2;              // EVRApplicationType：悬浮窗口应用
export const APP_BACKGROUND = 3;           // EVRApplicationType：后台应用，不会启动 SteamVR，未运行时初始化失败
export const ORIGIN_RAW = 2;               // ETrackingUniverseOrigin：驱动的原始空间
export const MAX_DEVICES = 64;             // k_unMaxTrackedDeviceCount
export const HMD_DEVICE = 0;               // k_unTrackedDeviceIndex_Hmd
export const ROLE_LEFT = 1;                // ETrackedControllerRole：左手
export const ROLE_RIGHT = 2;               // ETrackedControllerRole：右手
export const EVENT_QUIT = 700;             // EVREventType：SteamVR 正在退出
export const PROP_UNIVERSE_ID = 2004;      // ETrackedDeviceProperty：头显当前的追踪空间编号(uint64)
export const TRACKING_OK = 200;            // ETrackingResult：追踪正常
export const CONFIG_LIVE = 1;              // EChaperoneConfigFile：生效的配置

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
