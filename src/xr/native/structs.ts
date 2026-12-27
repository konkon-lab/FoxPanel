// OpenVR C 接口用到的结构体(koffi 命名类型，按 openvr_capi.h，Windows 下自然对齐；函数原型里按名字引用)和头文件里的常量。
// 由 test/vr-abi.test.ts 依据头文件核对。

import koffi from 'koffi';
import { isObject } from '../../shared/util.ts';
import { struct } from '../../native/ffi.ts';
import { isRigid, type Mat34 } from '../../shared/xr-mat.ts';

// 'Array'：读出的是普通数组(koffi 默认给 Float32Array)
const HmdMatrix34 = struct('HmdMatrix34_t', { m: koffi.array('float', 12, 'Array') });
const HmdVector3 = struct('HmdVector3_t', { v: koffi.array('float', 3, 'Array') });
const HmdVector2 = struct('HmdVector2_t', { v: koffi.array('float', 2, 'Array') });
export const TrackedDevicePose = struct('TrackedDevicePose_t', {
  mDeviceToAbsoluteTracking: HmdMatrix34, vVelocity: HmdVector3, vAngularVelocity: HmdVector3,
  eTrackingResult: 'int', bPoseIsValid: 'bool', bDeviceIsConnected: 'bool',
});
export const HmdQuad = struct('HmdQuad_t', { vCorners: koffi.array(HmdVector3, 4) });
struct('VROverlayIntersectionParams_t', { vSource: HmdVector3, vDirection: HmdVector3, eOrigin: 'int' });
struct('VROverlayIntersectionResults_t', { vPoint: HmdVector3, vNormal: HmdVector3, vUVs: HmdVector2, fDistance: 'float' });
const DigitalActionData = struct('InputDigitalActionData_t', {
  bActive: 'bool', activeOrigin: 'uint64', bState: 'bool', bChanged: 'bool', fUpdateTime: 'float',
});
const AnalogActionData = struct('InputAnalogActionData_t', {
  bActive: 'bool', activeOrigin: 'uint64', x: 'float', y: 'float', z: 'float', deltaX: 'float', deltaY: 'float', deltaZ: 'float', fUpdateTime: 'float',
});
const ActiveActionSet = struct('VRActiveActionSet_t', {
  ulActionSet: 'uint64', ulRestrictedToDevice: 'uint64', ulSecondaryActionSet: 'uint64', unPadding: 'uint32', nPriority: 'int32',
});
const VREvent = struct('VREvent_t', { eventType: 'uint32', trackedDeviceIndex: 'uint32', eventAgeSeconds: 'float', data: koffi.array('uint64', 6) });
struct('Texture_t', { handle: 'void *', eType: 'int', eColorSpace: 'int' });
struct('VRTextureBounds_t', { uMin: 'float', vMin: 'float', uMax: 'float', vMax: 'float' });
struct('RenderModel_ComponentState_t', { mTrackingToComponentRenderModel: HmdMatrix34, mTrackingToComponentLocal: HmdMatrix34, uProperties: 'uint32' });
struct('RenderModel_ControllerMode_State_t', { bScrollWheelVisible: 'bool' });

// 结构体的字节数(原生调用要传)
export const SIZE = {
  digital: koffi.sizeof(DigitalActionData), analog: koffi.sizeof(AnalogActionData), actionSet: koffi.sizeof(ActiveActionSet), event: koffi.sizeof(VREvent), pose: koffi.sizeof(TrackedDevicePose),
  quad: koffi.sizeof(HmdQuad),
};

// openvr_capi.h 里的常量
export const OPENVR_VERSION = [2, 15, 6] as const;   // OpenVR SDK 的主版本、次版本、构建号
export const APP_OVERLAY = 2;                // EVRApplicationType：悬浮窗口应用
export const APP_BACKGROUND = 3;             // EVRApplicationType：后台应用，不会启动 SteamVR，未运行时初始化失败
export const INIT_INTERFACE_NOT_FOUND = 105; // EVRInitError：所需版本的接口不存在
export const ORIGIN_STANDING = 1;            // ETrackingUniverseOrigin：站立空间
export const ORIGIN_RAW = 2;                 // ETrackingUniverseOrigin：驱动的原始空间，不随游玩空间的移动而变化
export const MAX_DEVICES = 64;               // k_unMaxTrackedDeviceCount：设备序号的上限
export const HMD_DEVICE = 0;                 // k_unTrackedDeviceIndex_Hmd：头显的设备序号
export const ROLE_LEFT = 1;                  // ETrackedControllerRole：左手
export const ROLE_RIGHT = 2;                 // ETrackedControllerRole：右手
export const EVENT_QUIT = 700;               // EVREventType：SteamVR 正在退出
export const EVENT_ROOM_SETUP = 807;         // EVREventType：房间设置已写入配置
export const EVENT_STANDING_RESET = 808;     // EVREventType：站立空间的原点已重置(重新居中)
export const TRACKING_OK = 200;              // ETrackingResult：追踪正常
export const CONFIG_LIVE = 1;                // EChaperoneConfigFile：生效的空间配置
export const PROP_MODEL_NUMBER = 1001;       // ETrackedDeviceProperty：设备型号(字符串)
export const PROP_RENDER_MODEL = 1003;       // ETrackedDeviceProperty：设备模型名(字符串)
export const PROP_DISPLAY_FREQUENCY = 2002;  // ETrackedDeviceProperty：头显刷新率(Hz)
export const PROP_UNIVERSE_ID = 2004;        // ETrackedDeviceProperty：头显当前的追踪空间编号(uint64)，0 = 没有
export const TEXTURE_DIRECTX = 0;            // ETextureType：D3D11 纹理
export const OVERLAY_KEY_IN_USE = 17;        // EVROverlayError：悬浮窗口的键已经有了
export const FLAG_PREMULTIPLIED = 1 << 21;   // VROverlayFlags：悬浮窗口的纹理是预乘透明度的
export const FLAG_NO_BACKSIDE = 1 << 29;     // VROverlayFlags：不绘制原生背板
export const EYE_LEFT = 0;                   // EVREye：左眼
export const EYE_RIGHT = 1;                  // EVREye：右眼
export const COMPOSITOR_OK = 0;              // EVRCompositorError：没有出错
export const PRIORITY_BLOCK = 0x01ffffff;    // k_nActionSetOverlayGlobalPriorityMax：悬浮窗口应用的动作集能用的最高输入优先级

export type Eye = typeof EYE_LEFT | typeof EYE_RIGHT;

export const DEFAULT_HZ = 90;                // 无法读取头显刷新率时使用的值(Hz)
export const EVENTS_MAX = 64;                // 一帧最多取的事件数
export const RGBA_BYTES = 4;                 // 交给 SetOverlayRaw 的图像每像素的字节数

// koffi 读出的一个设备的姿态
export interface RawPose { mDeviceToAbsoluteTracking: { m: Mat34 }; eTrackingResult: number; bPoseIsValid: boolean; bDeviceIsConnected: boolean }

// 结构体里的 3×4 矩阵(koffi 读出的是 { m: 12 个 float })收窄成刚体变换；不是的时候为 null
export function matrixOf(raw: unknown): Mat34 | null {
  const m = isObject(raw) ? raw['m'] : null;
  if (!Array.isArray(m)) return null;
  const list = m.map(Number);
  return isRigid(list) ? list : null;
}
