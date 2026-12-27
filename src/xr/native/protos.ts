// 手写的函数原型(koffi 声明)和 OpenVR 各接口的函数表。带调用约定的声明都放在这个文件里，
// 由 test/vr-abi.test.ts 依据 openvr_capi.h 核对。声明里括号前的名字是整个进程共用的命名类型，各条不重名。

import {
  IVRApplications_METHODS, IVRApplications_VERSION, IVRChaperoneSetup_METHODS, IVRChaperoneSetup_VERSION, IVRCompositor_METHODS, IVRCompositor_VERSION, IVRInput_METHODS, IVRInput_VERSION,
  IVROverlay_METHODS, IVROverlay_VERSION, IVRRenderModels_METHODS, IVRRenderModels_VERSION, IVRSystem_METHODS, IVRSystem_VERSION,
} from './fntables.ts';
import type { Table } from './table.ts';

// 接口 → 函数表里的方法名 → 声明
export const PROTOS = {
  IVRSystem: {
    GetProjectionRaw: 'void __stdcall vrProjectionRaw(int eye, _Out_ float *left, _Out_ float *right, _Out_ float *top, _Out_ float *bottom)',
    GetEyeToHeadTransform: 'HmdMatrix34_t __stdcall vrEyeToHead(int eye)',
    GetDeviceToAbsoluteTrackingPose: 'void __stdcall vrGetPoses(int origin, float predict, void *poses, uint32 count)',
    GetRawZeroPoseToStandingAbsoluteTrackingPose: 'HmdMatrix34_t __stdcall vrRawToStanding()',
    GetTrackedDeviceIndexForControllerRole: 'uint32 __stdcall vrRoleIndex(int role)',
    GetStringTrackedDeviceProperty: 'uint32 __stdcall vrStringProp(uint32 dev, int prop, void *buf, uint32 size, _Out_ int *err)',
    GetFloatTrackedDeviceProperty: 'float __stdcall vrFloatProp(uint32 dev, int prop, _Out_ int *err)',
    GetUint64TrackedDeviceProperty: 'uint64 __stdcall vrUint64Prop(uint32 dev, int prop, _Out_ int *err)',
    GetOutputDevice: 'void __stdcall vrOutputDevice(_Out_ uint64 *dev, int type, void *vk)',
    PollNextEvent: 'bool __stdcall vrPollEvent(_Out_ VREvent_t *ev, uint32 size)',
    SetSDKVersion: 'int __stdcall vrSetSDKVersion(uint32 major, uint32 minor, uint32 build)',
  },
  IVROverlay: {
    FindOverlay: 'int __stdcall vrFindOverlay(const char *key, _Out_ uint64 *h)',
    CreateOverlay: 'int __stdcall vrCreateOverlay(const char *key, const char *name, _Out_ uint64 *h)',
    DestroyOverlay: 'int __stdcall vrDestroyOverlay(uint64 h)',
    ShowOverlay: 'int __stdcall vrShowOverlay(uint64 h)',
    HideOverlay: 'int __stdcall vrHideOverlay(uint64 h)',
    SetOverlayWidthInMeters: 'int __stdcall vrSetWidth(uint64 h, float w)',
    SetOverlaySortOrder: 'int __stdcall vrSetSortOrder(uint64 h, uint32 order)',
    SetOverlayFlag: 'int __stdcall vrSetOverlayFlag(uint64 h, int flag, bool on)',
    SetOverlayRaw: 'int __stdcall vrSetRaw(uint64 h, void *pixels, uint32 width, uint32 height, uint32 bytesPerPixel)',
    SetOverlayTexture: 'int __stdcall vrSetTexture(uint64 h, const Texture_t *tex)',
    SetOverlayTextureBounds: 'int __stdcall vrSetTextureBounds(uint64 h, const VRTextureBounds_t *b)',
    SetOverlayTransformAbsolute: 'int __stdcall vrSetTransform(uint64 h, int origin, const HmdMatrix34_t *m)',
    SetOverlayTransformTrackedDeviceRelative: 'int __stdcall vrSetTransformRelative(uint64 h, uint32 device, const HmdMatrix34_t *m)',
    ComputeOverlayIntersection: 'bool __stdcall vrIntersect(uint64 h, const VROverlayIntersectionParams_t *p, _Out_ VROverlayIntersectionResults_t *r)',
    IsDashboardVisible: 'bool __stdcall vrDashboardVisible()',
    WaitFrameSync: 'int __stdcall vrWaitFrameSync(uint32 timeoutMs)',
  },
  IVRInput: {
    SetActionManifestPath: 'int __stdcall vrSetManifest(const char *path)',
    GetActionSetHandle: 'int __stdcall vrActionSet(const char *name, _Out_ uint64 *h)',
    GetActionHandle: 'int __stdcall vrAction(const char *name, _Out_ uint64 *h)',
    GetInputSourceHandle: 'int __stdcall vrSource(const char *path, _Out_ uint64 *h)',
    UpdateActionState: 'int __stdcall vrUpdate(const VRActiveActionSet_t *sets, uint32 size, uint32 count)',
    GetDigitalActionData: 'int __stdcall vrDigital(uint64 action, _Out_ InputDigitalActionData_t *d, uint32 size, uint64 device)',
    GetAnalogActionData: 'int __stdcall vrAnalog(uint64 action, _Out_ InputAnalogActionData_t *d, uint32 size, uint64 device)',
    TriggerHapticVibrationAction: 'int __stdcall vrHaptic(uint64 action, float start, float duration, float frequency, float amplitude, uint64 device)',
    OpenBindingUI: 'int __stdcall vrOpenBindings(const char *key, uint64 set, uint64 device, bool desktop)',
  },
  IVRApplications: {
    AddApplicationManifest: 'int __stdcall vrAddManifest(const char *path, bool temp)',
    IsApplicationInstalled: 'bool __stdcall vrIsInstalled(const char *key)',
    SetApplicationAutoLaunch: 'int __stdcall vrAutoLaunch(const char *key, bool on)',
    IdentifyApplication: 'int __stdcall vrIdentifyApplication(uint32 processId, const char *appKey)',
  },
  IVRRenderModels: {
    GetComponentStateForDevicePath: 'bool __stdcall vrComponent(const char *model, const char *component, uint64 device, const RenderModel_ControllerMode_State_t *mode, _Out_ RenderModel_ComponentState_t *out)',
  },
  IVRCompositor: {
    GetMirrorTextureD3D11: 'int __stdcall vrMirrorTexture(int eye, void *device, _Out_ void **view)',
    ReleaseMirrorTextureD3D11: 'void __stdcall vrReleaseMirrorTexture(void *view)',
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

// openvr_api.dll 入口函数的声明，键是导出名
export const ENTRY_PROTOS = {
  VR_IsRuntimeInstalled: 'bool __cdecl VR_IsRuntimeInstalled()',
  VR_InitInternal2: 'uint32 __cdecl VR_InitInternal2(_Out_ int *err, int type, const char *info)',
  VR_ShutdownInternal: 'void __cdecl VR_ShutdownInternal()',
  VR_IsInterfaceVersionValid: 'bool __cdecl VR_IsInterfaceVersionValid(const char *name)',
  VR_GetGenericInterface: 'void * __cdecl VR_GetGenericInterface(const char *name, _Out_ int *err)',
  VR_GetVRInitErrorAsSymbol: 'const char * __cdecl VR_GetVRInitErrorAsSymbol(int error)',
  VR_GetVRInitErrorAsEnglishDescription: 'const char * __cdecl VR_GetVRInitErrorAsEnglishDescription(int error)',
} as const;

// 一个接口：版本(取函数表用的名字)、头文件里的方法顺序、写了原型的方法；写了原型的方法都要在方法顺序里
function iface<M extends string, P extends M>(version: string, methods: readonly M[], protos: Readonly<Record<P, string>>) {
  return { version, methods, protos };
}

// 能取函数表的接口
export const INTERFACES = {
  system: iface(IVRSystem_VERSION, IVRSystem_METHODS, PROTOS.IVRSystem),
  overlay: iface(IVROverlay_VERSION, IVROverlay_METHODS, PROTOS.IVROverlay),
  actions: iface(IVRInput_VERSION, IVRInput_METHODS, PROTOS.IVRInput),
  applications: iface(IVRApplications_VERSION, IVRApplications_METHODS, PROTOS.IVRApplications),
  renderModels: iface(IVRRenderModels_VERSION, IVRRenderModels_METHODS, PROTOS.IVRRenderModels),
  compositor: iface(IVRCompositor_VERSION, IVRCompositor_METHODS, PROTOS.IVRCompositor),
  chaperone: iface(IVRChaperoneSetup_VERSION, IVRChaperoneSetup_METHODS, PROTOS.IVRChaperoneSetup),
};
export type TableName = keyof typeof INTERFACES;
// 各接口的函数表
export type Tables = { [K in TableName]: Table<keyof (typeof INTERFACES)[K]['protos'] & string> };
