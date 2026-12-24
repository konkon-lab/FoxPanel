// 进程和句柄(kernel32)：打开别的进程、在进程之间复制句柄、关闭句柄。主进程、VR 运行时的工作线程和组件进程共用。
// koffi 在第一次调用时才加载(不收帧、不用 VR 的组件进程不加载)；命名类型按线程各一份，这里只用不命名的声明。

import { createRequire } from 'node:module';
import type KoffiLib from 'koffi';

export const PROCESS_DUP_HANDLE = 0x40;          // OpenProcess 的权限：可以往这个进程里复制句柄
export const DUPLICATE_CLOSE_SOURCE = 0x1;       // DuplicateHandle 的选项：源句柄成功或失败都关闭
export const DUPLICATE_SAME_ACCESS = 0x2;        // DuplicateHandle 的选项：新句柄的权限和原句柄相同

const nodeRequire = createRequire(import.meta.url);
let koffiLib: typeof KoffiLib | null = null;
// 取 koffi，第一次调用时加载
export const koffi = (): typeof KoffiLib => (koffiLib ??= nodeRequire('koffi') as typeof KoffiLib);

// koffi 的 uint64：安全整数范围内是 number，否则是 bigint
type Handle = number | bigint;

interface Kernel32 {
  open(access: number, inherit: boolean, pid: number): Handle;
  duplicate(from: bigint, handle: bigint, to: bigint, out: [Handle], access: number, inherit: boolean, options: number): boolean;
  close(handle: bigint): boolean;
  self(): Handle;
}

let kernel32: Kernel32 | null = null;
function api(): Kernel32 {
  if (kernel32) return kernel32;
  const lib = koffi().load('kernel32.dll');
  kernel32 = {
    open: lib.func('uint64 __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)') as Kernel32['open'],
    duplicate: lib.func('bool __stdcall DuplicateHandle(uint64 srcProc, uint64 src, uint64 dstProc, _Out_ uint64 *dst, uint32 access, bool inherit, uint32 options)') as Kernel32['duplicate'],
    close: lib.func('bool __stdcall CloseHandle(uint64 h)') as Kernel32['close'],
    self: lib.func('uint64 __stdcall GetCurrentProcess()') as Kernel32['self'],
  };
  return kernel32;
}

// 打开 pid 的进程，只申请 access 里的权限；无法打开时为 null
export function openProcess(pid: number, access: number): bigint | null {
  return BigInt(api().open(access, false, pid)) || null;
}

// 本进程的伪句柄，作 duplicate 的一方用，不需关闭
export const currentProcess = (): bigint => BigInt(api().self());

// 把 from 进程的句柄复制进 to 进程，返回那边的句柄值；失败时为 null。access 是新句柄的权限，options 带 DUPLICATE_SAME_ACCESS 时不看
export function duplicate(from: bigint, handle: bigint, to: bigint, access: number, options: number): bigint | null {
  const out: [Handle] = [0n];
  return api().duplicate(from, handle, to, out, access, false, options) ? BigInt(out[0]) : null;
}

// 把本进程的句柄复制进 process 进程，权限和原句柄相同；返回那边的句柄值，失败时为 null
export function duplicateInto(process: bigint, handle: bigint): bigint | null {
  return duplicate(currentProcess(), handle, process, 0, DUPLICATE_SAME_ACCESS);
}

// 关闭本进程的句柄；返回是否已关闭
export const closeHandle = (handle: bigint): boolean => api().close(handle);
