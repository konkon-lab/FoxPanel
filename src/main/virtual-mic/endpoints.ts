// Windows 里的音频端点(MMDevice API，koffi 调 COM)：列出播放或录音的各个端点(状态、所在设备接口的名字、显示的名字、
// 设备描述、外形、音量和静音)；把一个在用的端点的音量设成 0 dB 并取消静音。
// 设备接口的名字是驱动写的，用户给端点改名时它不变。端点 ID 不留到下一次调用(驱动更新后会变)。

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
  interfaceName: string | null;   // 所在设备接口的名字(PKEY_DeviceInterface_FriendlyName)；没有这一项时为 null
  name: string | null;            // 系统里显示的名字(PKEY_Device_FriendlyName)，用户能改
  description: string | null;     // 设备描述(PKEY_Device_DeviceDesc)
  formFactor: number | null;      // 外形(PKEY_AudioEndpoint_FormFactor，EndpointFormFactor 的值)
  db: number | null;              // 音量(dB)；端点不在用时为 null
  mute: boolean | null;           // 静音时为 true；端点不在用时为 null
}

// Windows SDK 头文件里的常量(测试比对)
export const CONSTANTS = {
  eRender: 0,                       // EDataFlow：播放
  eCapture: 1,                      // EDataFlow：录音
  DEVICE_STATEMASK_ALL: 0xf,        // 各种状态的端点都列出
  STGM_READ: 0,                     // 只读打开属性存储
  CLSCTX_ALL: 0x17,                 // 进程内、进程外的服务都行
  COINIT_MULTITHREADED: 0,          // 进多线程套间
  RPC_E_CHANGED_MODE: 0x80010106,   // 线程已经进了单线程套间
  VT_UI4: 19,                       // PROPVARIANT 里是 32 位无符号整数
  VT_LPWSTR: 31,                    // PROPVARIANT 里是以零结尾的 UTF-16 文字的指针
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

const PROPVARIANT_BYTES = 24;   // 64 位进程里 PROPVARIANT 的字节数：类型 vt 在开头 2 个字节
const VARIANT_VALUE = 8;        // PROPVARIANT 里值的偏移

// 各方法的原型(原型名在整个进程里共用，起的名字不和别处的重)
const ENUM_ENDPOINTS = 'int __stdcall MmEnumAudioEndpoints(void *self, int flow, uint32 mask, _Out_ void **devices)';
const GET_COUNT = 'int __stdcall MmCollectionGetCount(void *self, _Out_ uint32 *count)';
const ITEM = 'int __stdcall MmCollectionItem(void *self, uint32 index, _Out_ void **device)';
const ACTIVATE = 'int __stdcall MmDeviceActivate(void *self, const GUID *iid, uint32 context, void *params, _Out_ void **object)';
const OPEN_STORE = 'int __stdcall MmDeviceOpenPropertyStore(void *self, uint32 access, _Out_ void **store)';
const GET_STATE = 'int __stdcall MmDeviceGetState(void *self, _Out_ uint32 *state)';
const GET_VALUE = 'int __stdcall PropertyStoreGetValue(void *self, const PROPERTYKEY *key, void *value)';
const SET_LEVEL = 'int __stdcall EndpointVolumeSetMasterVolumeLevel(void *self, float db, const GUID *context)';
const GET_LEVEL = 'int __stdcall EndpointVolumeGetMasterVolumeLevel(void *self, _Out_ float *db)';
const SET_MUTE = 'int __stdcall EndpointVolumeSetMute(void *self, int mute, const GUID *context)';
const GET_MUTE = 'int __stdcall EndpointVolumeGetMute(void *self, _Out_ int *mute)';

// GetState 给的值 → 端点的状态：DEVICE_STATE_ACTIVE、DISABLED、NOTPRESENT、UNPLUGGED
const STATES: Readonly<Record<number, EndpointState>> = { 1: 'active', 2: 'disabled', 4: 'notpresent', 8: 'unplugged' };

// 端点状态的值 → 端点的状态；不认识的值为 null
export const endpointState = (value: number): EndpointState | null => STATES[value] ?? null;

// PROPVARIANT(variant 是它的字节)里的文字：类型是 VT_LPWSTR 并且指针不空时从指针复制出来，别的为 null
export function variantText(variant: Buffer): string | null {
  if (variant.readUInt16LE(0) !== CONSTANTS.VT_LPWSTR) return null;
  const address = variant.readBigUInt64LE(VARIANT_VALUE);
  return address === 0n ? null : koffi.decode.string16(address);
}

// PROPVARIANT 里的 32 位无符号整数：类型是 VT_UI4 时给出，别的为 null
export function variantNumber(variant: Buffer): number | null {
  return variant.readUInt16LE(0) === CONSTANTS.VT_UI4 ? variant.readUInt32LE(VARIANT_VALUE) : null;
}

// 设备接口的名字去掉 Windows 加的序号：同名的设备接口不止一个在用时，名字前有「2- 」这样的序号
export const plainInterfaceName = (name: string): string => name.replace(/^\d+- /, '');

type NativeCall = (...args: unknown[]) => unknown;

// ole32 里用到的函数
interface Ole {
  create: NativeCall;   // CoCreateInstance
  clear: NativeCall;    // PropVariantClear
}
let ole: Ole | null = null;

// 第一次用时加载 ole32，并在当前线程上初始化 COM(要多线程套间)，到进程结束都不退出。
// Electron 主进程的主线程已经由 Chromium 进了单线程套间，这里得到 RPC_E_CHANGED_MODE，照常用；
// 单独跑的 Node 里这个线程进多线程套间，已经进过时得到 S_FALSE。
// MMDevice API 的对象在本进程里(ThreadingModel 是 Both)，两种套间里都直接调用
function bindings(): Ole {
  if (ole) return ole;
  const lib = loadLib('ole32.dll');
  const init = lib.func('int __stdcall CoInitializeEx(void *reserved, uint32 mode)') as NativeCall;
  const hr = Number(init(null, CONSTANTS.COINIT_MULTITHREADED)) >>> 0;
  if (hr !== CONSTANTS.RPC_E_CHANGED_MODE) check(hr, 'CoInitializeEx');
  ole = {
    create: lib.func('int __stdcall CoCreateInstance(const GUID *clsid, void *outer, uint32 context, const GUID *iid, _Out_ void **object)') as NativeCall,
    clear: lib.func('int __stdcall PropVariantClear(void *value)') as NativeCall,
  };
  return ole;
}

// 输出参数里的接口指针；调用成功却给了空指针时抛出
function objectOut(out: readonly unknown[], what: string): unknown {
  const ptr = out[0];
  if (!ptr) throw new Error(`${what} 没有给出对象`);
  return ptr;
}

// 调一个最后一个参数输出接口指针的方法，返回那个指针；失败时抛出
export function objectCall<M extends string>(object: Com<M>, method: NoInfer<M>, decl: string, ...args: unknown[]): unknown {
  const out: unknown[] = [null];
  check(object.call(method, decl, ...args, out), method);
  return objectOut(out, method);
}

// 调一个最后一个参数输出一个数的方法，返回那个数；失败时抛出
export function numberCall<M extends string>(object: Com<M>, method: NoInfer<M>, decl: string, ...args: unknown[]): number {
  const out: unknown[] = [0];
  check(object.call(method, decl, ...args, out), method);
  const value = out[0];
  if (typeof value !== 'number') throw new Error(`${method} 没有给出数值`);
  return value;
}

// 接口指针包成 Com 交给 use，用完放掉(出错时也放)
export function withObject<M extends string, T>(ptr: unknown, methods: readonly M[], use: (object: Com<M>) => T): T {
  try {
    return use(new Com(ptr, methods));
  } finally {
    releaseCom(ptr);
  }
}

// 列出 flow 方向的全部端点(各种状态的)，每个交给 visit，收下 visit 给的不是 null 的结果。visit 之外不能留着 device
export function scanEndpoints<T>(flow: Flow, visit: (device: Device) => T | null): T[] {
  const out: unknown[] = [null];
  check(bindings().create(CLSID_ENUMERATOR, null, CONSTANTS.CLSCTX_ALL, IID_ENUMERATOR, out), 'CoCreateInstance(MMDeviceEnumerator)');
  return withObject(objectOut(out, 'CoCreateInstance(MMDeviceEnumerator)'), METHODS.IMMDeviceEnumerator, enumerator => {
    const direction = flow === 'render' ? CONSTANTS.eRender : CONSTANTS.eCapture;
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

// 属性存储里的一项交给 read 读出；读完清掉系统分配的内存
function property<T>(store: PropertyStore, key: object, read: (variant: Buffer) => T): T {
  const value = Buffer.alloc(PROPVARIANT_BYTES);
  try {
    check(store.call('GetValue', GET_VALUE, key, value), 'GetValue');
    return read(value);
  } finally {
    bindings().clear(value);
  }
}

// 端点的状态；系统给了不认识的值时抛出
function stateOf(device: Device): EndpointState {
  const value = numberCall(device, 'GetState', GET_STATE);
  const state = endpointState(value);
  if (state === null) throw new Error(`GetState 给了不认识的状态 0x${value.toString(16)}`);
  return state;
}

// 端点的音量控制交给 use，用完放掉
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

// 端点的音量设成 db(dB，按 32 位浮点数交给系统)、静音设成 mute；调用失败时抛出，音量没设成时不设静音
export function setVolume(volume: Volume, db: number, mute: boolean): void {
  check(volume.call('SetMasterVolumeLevel', SET_LEVEL, db, null), 'SetMasterVolumeLevel');
  check(volume.call('SetMute', SET_MUTE, mute ? 1 : 0, null), 'SetMute');
}

// 一个端点的各项；在用的读音量和静音，别的不碰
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

// 端点所在设备接口的名字；没有这一项时为 null
export function interfaceNameOf(device: Device): string | null {
  return withObject(objectCall(device, 'OpenPropertyStore', OPEN_STORE, CONSTANTS.STGM_READ), METHODS.IPropertyStore,
    store => property(store, KEYS.interfaceName, variantText));
}

// flow 方向的端点；给了 wanted 时只列设备接口的名字被它认下的(别的端点只读名字，不读其余各项)。音频服务不可用等调用失败时抛出
export function listEndpoints(flow: Flow, wanted?: (interfaceName: string | null) => boolean): AudioEndpoint[] {
  return scanEndpoints(flow, device => (!wanted || wanted(interfaceNameOf(device)) ? describeEndpoint(flow, device) : null));
}

// flow 方向里 pick 认下的、在用的端点：音量设成 0 dB 并取消静音；一个都没有时为 false。调用失败时抛出
export function resetEndpointGain(flow: Flow, pick: (endpoint: AudioEndpoint) => boolean): boolean {
  const reset = scanEndpoints(flow, device => {
    const endpoint = describeEndpoint(flow, device);
    if (endpoint.state !== 'active' || !pick(endpoint)) return null;
    withVolume(device, volume => setVolume(volume, 0, false));
    return true;
  });
  return reset.length > 0;
}
