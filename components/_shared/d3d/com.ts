// COM 对象的调用(koffi 按虚表里的序号取函数指针)、接口 ID、HRESULT 的检查。

import koffi, { type TypeObject } from 'koffi';
import { proto, PTR_SIZE, struct } from '../ffi.ts';

struct('GUID', { d1: 'uint32', d2: 'uint16', d3: 'uint16', d4: koffi.array('uint8', 8) });
struct('LUID', { LowPart: 'uint32', HighPart: 'int32' });

// 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' → GUID 结构
export function guid(text: string): object {
  const b = Buffer.from(text.replace(/-/g, ''), 'hex');
  return { d1: b.readUInt32BE(0), d2: b.readUInt16BE(4), d3: b.readUInt16BE(6), d4: [...b.subarray(8, 16)] };
}

// 表示设备丢失的 HRESULT：DXGI_ERROR_DEVICE_REMOVED、DEVICE_HUNG、DEVICE_RESET、DRIVER_INTERNAL_ERROR
const DEVICE_LOST = [0x887a0005, 0x887a0006, 0x887a0007, 0x887a0020];

export const IUNKNOWN_METHODS = ['QueryInterface', 'AddRef', 'Release'] as const;
export const QUERY_INTERFACE = 'int __stdcall QueryInterface(void *self, const GUID *riid, _Out_ void **out)';
export const RELEASE = 'uint32 __stdcall Release(void *self)';

// 一个 COM 对象：按方法名从虚表取函数指针调用(第一个参数是 this)；已取得的函数指针和原型予以缓存
export class Com<M extends string> {
  readonly ptr: unknown;
  private readonly methods: readonly M[];
  private readonly bound = new Map<M, { fn: unknown; type: TypeObject }>();

  constructor(ptr: unknown, methods: readonly M[]) {
    this.ptr = ptr;
    this.methods = methods;
  }

  call(name: M, decl: string, ...args: unknown[]): unknown {
    let m = this.bound.get(name);
    if (!m) {
      const index = this.methods.indexOf(name);
      if (index < 0) throw new Error(`虚表中不存在 ${name}`);
      const vtbl = koffi.decode(this.ptr, 'void *') as unknown;
      m = { fn: koffi.decode(vtbl, index * PTR_SIZE, 'void *') as unknown, type: proto(decl) };
      this.bound.set(name, m);
    }
    return koffi.call(m.fn, m.type, this.ptr, ...args) as unknown;
  }
}

// 释放 COM 对象的引用；空指针时忽略
export function releaseCom(ptr: unknown): void {
  if (ptr) new Com(ptr, IUNKNOWN_METHODS).call('Release', RELEASE);
}

// 显卡设备丢了(驱动重置、显卡被移除)：该设备上的调用均会失败，须释放后重新创建
export class GpuLost extends Error {}

// HRESULT(有符号或无符号的 32 位数)是否属于表示设备丢失的错误码
export const deviceLost = (hr: unknown): boolean => DEVICE_LOST.includes(Number(hr) >>> 0);

// HRESULT 为失败时抛出；设备丢了时抛出的是 GpuLost
export function check(hr: unknown, what: string): void {
  const code = Number(hr) >>> 0;
  if (code < 0x80000000) return;
  const text = `${what} 失败 0x${code.toString(16)}`;
  throw deviceLost(code) ? new GpuLost(text) : new Error(text);
}
