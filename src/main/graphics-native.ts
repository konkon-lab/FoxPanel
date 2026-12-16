// Windows 显卡目录：按高性能优先枚举硬件适配器，用设备实例键生成稳定标识，LUID 只供本次启动使用。

import { createHash } from 'node:crypto';
import koffi, { type LibraryHandle, type TypeObject } from 'koffi';
import type { GraphicsAdapter, GraphicsCatalog } from '../shared/types.ts';
import { errorText } from '../shared/util.ts';

const PTR_BYTES = koffi.sizeof('void *');
const WCHAR_BYTES = 2;
const KEY_CHARS = 4096;                 // 设备实例键缓冲区的 UTF-16 字符数
const NOT_FOUND = 0x887a0002;          // DXGI_ERROR_NOT_FOUND：已经枚举完
const HIGH_PERFORMANCE = 2;            // DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE
const NON_HARDWARE = 0x3;              // DXGI_ADAPTER_FLAG_REMOTE | DXGI_ADAPTER_FLAG_SOFTWARE
const PHYSICAL_ADAPTER_PNP_KEY = 41;    // KMTQAITYPE_PHYSICALADAPTERPNPKEY
const PNP_HARDWARE = 1;                // D3DKMT_PNP_KEY_HARDWARE

// COM 接口 IID 的内存表示：IDXGIFactory6、IDXGIAdapter1
const FACTORY_IID = Buffer.from('4f69b6c109ffa944b03c77900a0a1d17', 'hex');
const ADAPTER_IID = Buffer.from('618f03293938264691fd086879011a05', 'hex');

const LUID = koffi.struct({ LowPart: 'uint32', HighPart: 'int32' });
const DESC = koffi.struct({
  Description: koffi.array('uint16', 128),
  VendorId: 'uint32', DeviceId: 'uint32', SubSysId: 'uint32', Revision: 'uint32',
  DedicatedVideoMemory: 'size_t', DedicatedSystemMemory: 'size_t', SharedSystemMemory: 'size_t',
  AdapterLuid: LUID, Flags: 'uint32',
});
const OPEN_ADAPTER = koffi.struct({ AdapterLuid: LUID, hAdapter: 'uint32' });
const PNP_KEY = koffi.struct({ PhysicalAdapterIndex: 'uint32', PnPKeyType: 'uint32', pDest: 'void *', pCchDest: 'void *' });
const QUERY_INFO = koffi.struct({ hAdapter: 'uint32', Type: 'uint32', pPrivateDriverData: 'void *', PrivateDriverDataSize: 'uint32' });

const RELEASE = koffi.proto('uint32 __stdcall FoxGraphicsRelease(void *self)');
const ENUM_ADAPTER = koffi.proto('int32 __stdcall FoxGraphicsEnumAdapter(void *self, uint32 index, uint32 preference, const void *iid, _Out_ void **adapter)');
const GET_DESC = koffi.proto('int32 __stdcall FoxGraphicsGetDesc(void *self, void *desc)');

type NativeCall = (...args: unknown[]) => unknown;
interface Native {
  libraries: readonly LibraryHandle[];   // 保留 DLL 句柄，函数指针使用期间不卸载
  createFactory: NativeCall;
  openAdapter: NativeCall;
  queryAdapter: NativeCall;
  closeAdapter: NativeCall;
}
let native: Native | undefined;

// 原生库和入口延迟加载；非 Windows 不加载 DLL
function bindings(): Native {
  if (native) return native;
  const dxgi = koffi.load('dxgi.dll');
  const gdi = koffi.load('gdi32.dll');
  native = {
    libraries: [dxgi, gdi],
    createFactory: dxgi.func('int32 __stdcall CreateDXGIFactory1(const void *iid, _Out_ void **factory)') as NativeCall,
    openAdapter: gdi.func('int32 __stdcall D3DKMTOpenAdapterFromLuid(void *data)') as NativeCall,
    queryAdapter: gdi.func('int32 __stdcall D3DKMTQueryAdapterInfo(const void *data)') as NativeCall,
    closeAdapter: gdi.func('int32 __stdcall D3DKMTCloseAdapter(const void *data)') as NativeCall,
  };
  return native;
}

// 原生 HRESULT / NTSTATUS 的有符号返回值转成无符号错误码
function code(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < -0x80000000 || value > 0xffffffff) {
    throw new Error('显卡接口返回了无效的状态码');
  }
  return value >>> 0;
}

function check(value: unknown, operation: string): void {
  const status = code(value);
  if (status >= 0x80000000) throw new Error(`${operation} 失败 0x${status.toString(16)}`);
}

// 按 Windows SDK 的 COM 虚表槽位调用；返回值交给调用处收窄
function call(object: unknown, slot: number, type: TypeObject, ...args: unknown[]): unknown {
  if (!object) throw new Error('显卡接口返回了空对象');
  const table: unknown = koffi.decode(object, 'void *');
  const fn: unknown = koffi.decode(table, slot * PTR_BYTES, 'void *');
  return koffi.call(fn, type, object, ...args) as unknown;
}

// 读取以零结尾的 UTF-16 文本；缓冲区必须包含终止符
function wideText(data: Buffer): string {
  for (let i = 0; i < data.length; i += WCHAR_BYTES) {
    if (data.readUInt16LE(i) === 0) return data.toString('utf16le', 0, i);
  }
  throw new Error('显卡接口返回的文字没有结束标记');
}

// 用物理设备实例键生成稳定标识；相同型号的两块显卡也能区分
function adapterId(api: Native, low: number, high: number): string {
  const opened = Buffer.alloc(koffi.sizeof(OPEN_ADAPTER));
  koffi.encode(opened, OPEN_ADAPTER, { AdapterLuid: { LowPart: low, HighPart: high }, hAdapter: 0 });
  check(api.openAdapter(opened), 'D3DKMTOpenAdapterFromLuid');
  const handle = opened.readUInt32LE(koffi.offsetof(OPEN_ADAPTER, 'hAdapter'));
  if (handle === 0) throw new Error('显卡接口返回了空设备句柄');
  try {
    const text = Buffer.alloc(KEY_CHARS * WCHAR_BYTES);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(KEY_CHARS);
    const key = Buffer.alloc(koffi.sizeof(PNP_KEY));
    koffi.encode(key, PNP_KEY, { PhysicalAdapterIndex: 0, PnPKeyType: PNP_HARDWARE, pDest: text, pCchDest: length });
    const query = Buffer.alloc(koffi.sizeof(QUERY_INFO));
    koffi.encode(query, QUERY_INFO, { hAdapter: handle, Type: PHYSICAL_ADAPTER_PNP_KEY, pPrivateDriverData: key, PrivateDriverDataSize: key.length });
    check(api.queryAdapter(query), 'D3DKMTQueryAdapterInfo(PnP)');
    const chars = length.readUInt32LE();
    if (chars === 0 || chars > KEY_CHARS) throw new Error('显卡接口返回了无效的设备实例键长度');
    const value = wideText(text.subarray(0, chars * WCHAR_BYTES)).trim();
    if (!value) throw new Error('显卡接口返回了空设备实例键');
    return `gpu:${createHash('sha256').update(value.toUpperCase()).digest('hex')}`;
  } finally {
    const closed = Buffer.alloc(4);
    closed.writeUInt32LE(handle);
    check(api.closeAdapter(closed), 'D3DKMTCloseAdapter');
  }
}

// 按 DXGI 高性能偏好返回硬件显卡；每次调用重新取 LUID 和设备名
export function listGraphicsAdapters(): GraphicsCatalog {
  if (process.platform !== 'win32') return { adapters: [], preferred: '', error: '' };
  const api = bindings();
  const out: unknown[] = [null];
  check(api.createFactory(FACTORY_IID, out), 'CreateDXGIFactory1(IDXGIFactory6)');
  const factory = out[0];
  const adapters: GraphicsAdapter[] = [];
  const errors: string[] = [];
  let preferred = '';
  let pendingPreference = true;   // 还未遇到排序中的首块硬件，且前面的设备都已确认不是硬件
  try {
    for (let index = 0; ; index++) {
      const found: unknown[] = [null];
      const status = code(call(factory, 29, ENUM_ADAPTER, index, HIGH_PERFORMANCE, ADAPTER_IID, found));
      if (status === NOT_FOUND) return { adapters, preferred, error: errors.join('; ') };
      check(status, 'EnumAdapterByGpuPreference');
      const adapter = found[0];
      try {
        const desc = Buffer.alloc(koffi.sizeof(DESC));
        check(call(adapter, 10, GET_DESC, desc), 'GetDesc1');
        if ((desc.readUInt32LE(koffi.offsetof(DESC, 'Flags')) & NON_HARDWARE) !== 0) continue;
        const isPreferred = pendingPreference;
        pendingPreference = false;
        const name = wideText(desc.subarray(0, 128 * WCHAR_BYTES)).trim();
        if (!name) throw new Error('显卡接口返回了空设备名');
        const offset = koffi.offsetof(DESC, 'AdapterLuid');
        const low = desc.readUInt32LE(offset);
        const high = desc.readInt32LE(offset + 4);
        const id = adapterId(api, low, high);
        if (isPreferred) preferred = id;
        // 同一块物理显卡可能有多个逻辑适配器，保留高性能排序里最靠前的一个
        const vendor = desc.readUInt32LE(koffi.offsetof(DESC, 'VendorId'));
        if (!adapters.some(item => item.id === id)) adapters.push({ id, name, vendor, luid: `${high},${low}` });
      } catch (e) {
        // 前面的设备无法读取时，高性能首选未知，后面的设备仍可手动选择
        pendingPreference = false;
        errors.push(`显卡 ${index + 1}: ${errorText(e)}`);
      } finally {
        if (adapter) call(adapter, 2, RELEASE);
      }
    }
  } finally {
    if (factory) call(factory, 2, RELEASE);
  }
}
