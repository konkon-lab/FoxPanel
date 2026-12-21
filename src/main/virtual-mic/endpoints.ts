// Windows 中的音频端点(MMDevice API，经 koffi 调用 COM)：列出播放或录音的各个端点(状态、所在设备接口的名字、显示的名字、
// 设备描述、外形、音量和静音)；将一个在用的端点的音量设为 0 dB 并取消静音。
// 设备接口的名字由驱动写入，用户重命名端点时保持不变。端点 ID 不保留到下一次调用(驱动更新后会变化)。

import koffi from 'koffi';
import type { VirtualMicEndpointState as EndpointState } from '../../shared/types.ts';
import { check, Com, guid, IUNKNOWN_METHODS, releaseCom } from '../../xr/native/com.ts';
import { loadLib, struct } from '../../xr/native/ffi.ts';

// 端点的方向：render 播放，capture 录音
export type Flow = 'render' | 'capture';

// 一个音频端点
export interface AudioEndpoint {
  flow: Flow;
  state: EndpointState;
  interfaceName: string | null;   // 所在设备接口的名字(PKEY_DeviceInterface_FriendlyName)；无此项时为 null
  name: string | null;            // 系统中显示的名字(PKEY_Device_FriendlyName)，用户可修改
  description: string | null;     // 设备描述(PKEY_Device_DeviceDesc)
  formFactor: number | null;      // 外形(PKEY_AudioEndpoint_FormFactor，EndpointFormFactor 的值)
  db: number | null;              // 音量(dB)；端点不在用时为 null
  mute: boolean | null;           // 静音时为 true；端点不在用时为 null
}

// Windows SDK 头文件里的常量(测试比对)
export const CONSTANTS = {
  eRender: 0,                       // EDataFlow：播放
  eCapture: 1,                      // EDataFlow：录音
  DEVICE_STATEMASK_ALL: 0xf,        // 列出各种状态的端点
  STGM_READ: 0,                     // 只读打开属性存储
  CLSCTX_ALL: 0x17,                 // 进程内、进程外的服务均可
  COINIT_MULTITHREADED: 0,          // 进入多线程套间
  RPC_E_CHANGED_MODE: 0x80010106,   // 线程已进入单线程套间
  VT_UI4: 19,                       // PROPVARIANT 中为 32 位无符号整数
  VT_LPWSTR: 31,                    // PROPVARIANT 中为以零结尾的 UTF-16 文字的指针
} as const;

// 用到的类 ID、接口 ID 和属性键(测试和 Windows SDK 头文件比对)
export const IDS = {
  MMDeviceEnumerator: 'bcde0395-e52f-467c-8e3d-c4579291692e',     // CLSID_MMDeviceEnumerator
  IMMDeviceEnumerator: 'a95664d2-9614-4f35-a746-de8db63617e6',
  IAudioEndpointVolume: '5cdf2c82-841e-4546-9722-0cf74078229a',
  DeviceInterfaceFriendlyName: { fmtid: '026e516e-b814-414b-83cd-856d6fef4822', pid: 2 },   // PKEY_DeviceInterface_FriendlyName
  DeviceFriendlyName: { fmtid: 'a45c254e-df1c-4efd-8020-67d146a850e0', pid: 14 },           // PKEY_Device_FriendlyName
  DeviceDesc: { fmtid: 'a45c254e-df1c-4efd-8020-67d146a850e0', pid: 2 },                    // PKEY_Device_DeviceDesc
  EndpointFormFactor: { fmtid: '1da5d803-d492-4edd-8c23-e0c0ffee7f0e', pid: 0 },            // PKEY_AudioEndpoint_FormFactor
} as const;

// 用到的 COM 接口的虚表，方法按 Windows SDK 头文件里的顺序(测试比对)
export const METHODS = {
  IMMDeviceEnumerator: [...IUNKNOWN_METHODS, 'EnumAudioEndpoints', 'GetDefaultAudioEndpoint', 'GetDevice',
    'RegisterEndpointNotificationCallback', 'UnregisterEndpointNotificationCallback'],
  IMMDeviceCollection: [...IUNKNOWN_METHODS, 'GetCount', 'Item'],
  IMMDevice: [...IUNKNOWN_METHODS, 'Activate', 'OpenPropertyStore', 'GetId', 'GetState'],
  IPropertyStore: [...IUNKNOWN_METHODS, 'GetCount', 'GetAt', 'GetValue', 'SetValue', 'Commit'],
  IAudioEndpointVolume: [...IUNKNOWN_METHODS, 'RegisterControlChangeNotify', 'UnregisterControlChangeNotify', 'GetChannelCount',
    'SetMasterVolumeLevel', 'SetMasterVolumeLevelScalar', 'GetMasterVolumeLevel', 'GetMasterVolumeLevelScalar',
    'SetChannelVolumeLevel', 'SetChannelVolumeLevelScalar', 'GetChannelVolumeLevel', 'GetChannelVolumeLevelScalar',
    'SetMute', 'GetMute', 'GetVolumeStepInfo', 'VolumeStepUp', 'VolumeStepDown', 'QueryHardwareSupport', 'GetVolumeRange'],
} as const;

// 一个端点(IMMDevice)
export type Device = Com<typeof METHODS.IMMDevice[number]>;

// 一个端点的音量控制(IAudioEndpointVolume)
export type Volume = Com<typeof METHODS.IAudioEndpointVolume[number]>;

type PropertyStore = Com<typeof METHODS.IPropertyStore[number]>;

struct('PROPERTYKEY', { fmtid: 'GUID', pid: 'uint32' });

const CLSID_ENUMERATOR = guid(IDS.MMDeviceEnumerator);
const IID_ENUMERATOR = guid(IDS.IMMDeviceEnumerator);
const IID_VOLUME = guid(IDS.IAudioEndpointVolume);
const keyOf = (id: { fmtid: string; pid: number }): object => ({ fmtid: guid(id.fmtid), pid: id.pid });
const KEYS = {
  interfaceName: keyOf(IDS.DeviceInterfaceFriendlyName),
  name: keyOf(IDS.DeviceFriendlyName),
  description: keyOf(IDS.DeviceDesc),
  formFactor: keyOf(IDS.EndpointFormFactor),
};

const PROPVARIANT_BYTES = 24;   // 64 位进程中 PROPVARIANT 的字节数：类型 vt 位于开头 2 个字节
const VARIANT_VALUE = 8;        // PROPVARIANT 中值的偏移

// 各方法的原型(原型名在整个进程中共用，所取名字不与别处重复)
const ENUM_ENDPOINTS = 'int __stdcall MmEnumAudioEndpoints(void *self, int flow, uint32 mask, _Out_ void **devices)';
const GET_COUNT = 'int __stdcall MmCollectionGetCount(void *self, _Out_ uint32 *count)';
const ITEM = 'int __stdcall MmCollectionItem(void *self, uint32 index, _Out_ void **device)';
const ACTIVATE = 'int __stdcall MmDeviceActivate(void *self, const GUID *iid, uint32 context, void *params, _Out_ void **object)';
const OPEN_STORE = 'int __stdcall MmDeviceOpenPropertyStore(void *self, uint32 access, _Out_ void **store)';
const GET_ID = 'int __stdcall MmDeviceGetId(void *self, _Out_ void **id)';
const GET_STATE = 'int __stdcall MmDeviceGetState(void *self, _Out_ uint32 *state)';
const GET_VALUE = 'int __stdcall PropertyStoreGetValue(void *self, const PROPERTYKEY *key, void *value)';
const SET_LEVEL = 'int __stdcall EndpointVolumeSetMasterVolumeLevel(void *self, float db, const GUID *context)';
const GET_LEVEL = 'int __stdcall EndpointVolumeGetMasterVolumeLevel(void *self, _Out_ float *db)';
const SET_MUTE = 'int __stdcall EndpointVolumeSetMute(void *self, int mute, const GUID *context)';
const GET_MUTE = 'int __stdcall EndpointVolumeGetMute(void *self, _Out_ int *mute)';

// GetState 返回的值 → 端点的状态：DEVICE_STATE_ACTIVE、DISABLED、NOTPRESENT、UNPLUGGED
const STATES: Readonly<Record<number, EndpointState>> = { 1: 'active', 2: 'disabled', 4: 'notpresent', 8: 'unplugged' };

// 端点状态的值 → 端点的状态；无法识别的值为 null
export const endpointState = (value: number): EndpointState | null => STATES[value] ?? null;

// PROPVARIANT(variant 为其字节)中的文字：类型为 VT_LPWSTR 且指针非空时从指针处复制，其他情况为 null
export function variantText(variant: Buffer): string | null {
  if (variant.readUInt16LE(0) !== CONSTANTS.VT_LPWSTR) return null;
  const address = variant.readBigUInt64LE(VARIANT_VALUE);
  return address === 0n ? null : koffi.decode.string16(address);
}

// PROPVARIANT 中的 32 位无符号整数：类型为 VT_UI4 时返回，其他情况为 null
export function variantNumber(variant: Buffer): number | null {
  return variant.readUInt16LE(0) === CONSTANTS.VT_UI4 ? variant.readUInt32LE(VARIANT_VALUE) : null;
}

// 移除设备接口名字中 Windows 添加的序号：同名的设备接口有多个在用时，名字前带有「2- 」形式的序号
export const plainInterfaceName = (name: string): string => name.replace(/^\d+- /, '');

type NativeCall = (...args: unknown[]) => unknown;

// ole32 中用到的函数
interface Ole {
  create: NativeCall;   // CoCreateInstance
  clear: NativeCall;    // PropVariantClear
  free: NativeCall;     // CoTaskMemFree
}
let ole: Ole | null = null;

// 首次使用时加载 ole32，并在当前线程上初始化 COM(请求多线程套间)，至进程结束均不退出。
// Electron 主进程的主线程已由 Chromium 进入单线程套间，此处得到 RPC_E_CHANGED_MODE，仍可使用；
// 单独运行的 Node 中该线程进入多线程套间，已进入时得到 S_FALSE。
// MMDevice API 的对象位于本进程中(ThreadingModel 为 Both)，两种套间中均直接调用
function bindings(): Ole {
  if (ole) return ole;
  const lib = loadLib('ole32.dll');
  const init = lib.func('int __stdcall CoInitializeEx(void *reserved, uint32 mode)') as NativeCall;
  const hr = Number(init(null, CONSTANTS.COINIT_MULTITHREADED)) >>> 0;
  if (hr !== CONSTANTS.RPC_E_CHANGED_MODE) check(hr, 'CoInitializeEx');
  ole = {
    create: lib.func('int __stdcall CoCreateInstance(const GUID *clsid, void *outer, uint32 context, const GUID *iid, _Out_ void **object)') as NativeCall,
    clear: lib.func('int __stdcall PropVariantClear(void *value)') as NativeCall,
    free: lib.func('void __stdcall CoTaskMemFree(void *memory)') as NativeCall,
  };
  return ole;
}

// 输出参数中的接口指针；调用成功但返回空指针时抛出
function objectOut(out: readonly unknown[], what: string): unknown {
  const ptr = out[0];
  if (!ptr) throw new Error(`${what} 没有给出对象`);
  return ptr;
}

// 调用最后一个参数输出接口指针的方法，返回该指针；失败时抛出
export function objectCall<M extends string>(object: Com<M>, method: NoInfer<M>, decl: string, ...args: unknown[]): unknown {
  const out: unknown[] = [null];
  check(object.call(method, decl, ...args, out), method);
  return objectOut(out, method);
}

// 调用最后一个参数输出一个数的方法，返回该数；失败时抛出
export function numberCall<M extends string>(object: Com<M>, method: NoInfer<M>, decl: string, ...args: unknown[]): number {
  const out: unknown[] = [0];
  check(object.call(method, decl, ...args, out), method);
  const value = out[0];
  if (typeof value !== 'number') throw new Error(`${method} 没有给出数值`);
  return value;
}

// 将接口指针包装为 Com 交给 use，使用后释放(出错时同样释放)
export function withObject<M extends string, T>(ptr: unknown, methods: readonly M[], use: (object: Com<M>) => T): T {
  try {
    return use(new Com(ptr, methods));
  } finally {
    releaseCom(ptr);
  }
}

// 创建一个进程内或进程外的 COM 对象，返回 iid 对应接口的指针(使用后须释放)；无法创建时抛出
export function createObject(clsid: object, iid: object, what: string): unknown {
  const out: unknown[] = [null];
  check(bindings().create(clsid, null, CONSTANTS.CLSCTX_ALL, iid, out), `CoCreateInstance(${what})`);
  return objectOut(out, `CoCreateInstance(${what})`);
}

// 端点的枚举器(IMMDeviceEnumerator)
export type Enumerator = Com<typeof METHODS.IMMDeviceEnumerator[number]>;

// 端点的枚举器交给 use，使用后释放
export function withEnumerator<T>(use: (enumerator: Enumerator) => T): T {
  return withObject(createObject(CLSID_ENUMERATOR, IID_ENUMERATOR, 'MMDeviceEnumerator'), METHODS.IMMDeviceEnumerator, use);
}

// flow 方向在系统中的编号(EDataFlow)
export const flowCode = (flow: Flow): number => (flow === 'render' ? CONSTANTS.eRender : CONSTANTS.eCapture);

// 端点的 ID；系统分配的该段文字读出后释放
export function endpointId(device: Device): string {
  const out: unknown[] = [null];
  check(device.call('GetId', GET_ID, out), 'GetId');
  const ptr = objectOut(out, 'GetId');
  try {
    return koffi.decode(ptr, 'char16_t', -1) as string;
  } finally {
    bindings().free(ptr);
  }
}

// 列出 flow 方向的全部端点(含各种状态)，逐个交给 visit，收集 visit 返回的非 null 结果。visit 之外不得保留 device
export function scanEndpoints<T>(flow: Flow, visit: (device: Device) => T | null): T[] {
  return withEnumerator(enumerator => {
    const direction = flowCode(flow);
    const list = objectCall(enumerator, 'EnumAudioEndpoints', ENUM_ENDPOINTS, direction, CONSTANTS.DEVICE_STATEMASK_ALL);
    return withObject(list, METHODS.IMMDeviceCollection, collection => {
      const count = numberCall(collection, 'GetCount', GET_COUNT);
      const found: T[] = [];
      for (let i = 0; i < count; i++) {
        const got = withObject(objectCall(collection, 'Item', ITEM, i), METHODS.IMMDevice, visit);
        if (got !== null) found.push(got);
      }
      return found;
    });
  });
}

// 属性存储中的一项交给 read 读出；读取后清除系统分配的内存
function property<T>(store: PropertyStore, key: object, read: (variant: Buffer) => T): T {
  const value = Buffer.alloc(PROPVARIANT_BYTES);
  try {
    check(store.call('GetValue', GET_VALUE, key, value), 'GetValue');
    return read(value);
  } finally {
    bindings().clear(value);
  }
}

// 端点的状态；系统返回无法识别的值时抛出
function stateOf(device: Device): EndpointState {
  const value = numberCall(device, 'GetState', GET_STATE);
  const state = endpointState(value);
  if (state === null) throw new Error(`GetState 给了不认识的状态 0x${value.toString(16)}`);
  return state;
}

// 端点的音量控制交给 use，使用后释放
function withVolume<T>(device: Device, use: (volume: Volume) => T): T {
  return withObject(objectCall(device, 'Activate', ACTIVATE, IID_VOLUME, CONSTANTS.CLSCTX_ALL, null), METHODS.IAudioEndpointVolume, use);
}

// 端点的音量(dB)和静音；调用失败时抛出
export function readVolume(volume: Volume): { db: number; mute: boolean } {
  return {
    db: numberCall(volume, 'GetMasterVolumeLevel', GET_LEVEL),
    mute: numberCall(volume, 'GetMute', GET_MUTE) !== 0,
  };
}

// 将端点的音量设为 db(dB，按 32 位浮点数传给系统)、静音设为 mute；调用失败时抛出，音量未设置成功时不设置静音
export function setVolume(volume: Volume, db: number, mute: boolean): void {
  check(volume.call('SetMasterVolumeLevel', SET_LEVEL, db, null), 'SetMasterVolumeLevel');
  check(volume.call('SetMute', SET_MUTE, mute ? 1 : 0, null), 'SetMute');
}

// 一个端点的各项；在用的端点读取音量和静音，其他端点不读取
export function describeEndpoint(flow: Flow, device: Device): AudioEndpoint {
  const state = stateOf(device);
  const facts = withObject(objectCall(device, 'OpenPropertyStore', OPEN_STORE, CONSTANTS.STGM_READ), METHODS.IPropertyStore, store => ({
    interfaceName: property(store, KEYS.interfaceName, variantText),
    name: property(store, KEYS.name, variantText),
    description: property(store, KEYS.description, variantText),
    formFactor: property(store, KEYS.formFactor, variantNumber),
  }));
  const level = state === 'active' ? withVolume(device, readVolume) : { db: null, mute: null };
  return { flow, state, ...facts, ...level };
}

// 端点所在设备接口的名字；无此项时为 null
export function interfaceNameOf(device: Device): string | null {
  return withObject(objectCall(device, 'OpenPropertyStore', OPEN_STORE, CONSTANTS.STGM_READ), METHODS.IPropertyStore,
    store => property(store, KEYS.interfaceName, variantText));
}

// flow 方向的端点；提供 wanted 时仅列出设备接口名字经其认定的端点(其他端点仅读取名字，不读取其余各项)。音频服务不可用等调用失败时抛出
export function listEndpoints(flow: Flow, wanted?: (interfaceName: string | null) => boolean): AudioEndpoint[] {
  return scanEndpoints(flow, device => (!wanted || wanted(interfaceNameOf(device)) ? describeEndpoint(flow, device) : null));
}

// flow 方向中经 pick 认定且在用的端点：音量设为 0 dB 并取消静音；无此类端点时为 false。调用失败时抛出
export function resetEndpointGain(flow: Flow, pick: (endpoint: AudioEndpoint) => boolean): boolean {
  const reset = scanEndpoints(flow, device => {
    const endpoint = describeEndpoint(flow, device);
    if (endpoint.state !== 'active' || !pick(endpoint)) return null;
    withVolume(device, volume => setVolume(volume, 0, false));
    return true;
  });
  return reset.length > 0;
}
