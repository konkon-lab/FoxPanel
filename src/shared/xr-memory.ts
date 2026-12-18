// VR 通道的原生部分(koffi)：建、打开、映射、关闭不命名的共享内存段和事件，把句柄复制进或交给别的进程，等事件，
// 原生内存之间的拷贝，只读地读出别的进程交来的段。
// 运行时的工作线程和组件进程各用一份；koffi 的命名类型按线程各一份，这里只用不命名的声明。
// koffi 在第一次调原生函数时才加载(组件进程不用 VR 时不加载)。

import { createRequire } from 'node:module';
import type KoffiLib from 'koffi';
import type { Memory } from './xr-channel.ts';

const nodeRequire = createRequire(import.meta.url);
let koffiLib: typeof KoffiLib | null = null;
const koffi = (): typeof KoffiLib => (koffiLib ??= nodeRequire('koffi') as typeof KoffiLib);

const PAGE_READWRITE = 0x04;
const FILE_MAP_ALL_ACCESS = 0xf001f;
const FILE_MAP_READ = 0x4;
const DUPLICATE_CLOSE_SOURCE = 0x1;
const DUPLICATE_SAME_ACCESS = 0x2;
const PROCESS_DUP_HANDLE = 0x40;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const SYNCHRONIZE = 0x100000;
const WAIT_OBJECT_0 = 0;
const INVALID_HANDLE = -1;
const SLIST_BYTES = 16;              // SLIST_HEADER 的大小(x64)
const SLIST_ALIGN = 16;              // SLIST_HEADER 要 16 字节对齐

interface Native {
  createMapping(file: number, sa: null, protect: number, hi: number, lo: number, name: null): bigint;
  map(h: bigint, access: number, hi: number, lo: number, bytes: number): unknown;
  unmap(view: unknown): boolean;
  close(h: bigint): boolean;
  createEvent(sa: null, manual: boolean, initial: boolean, name: null): bigint;
  setEvent(h: bigint): boolean;
  openProcess(access: number, inherit: boolean, pid: number): bigint;
  self(): bigint;
  duplicate(srcProc: bigint, src: bigint, dstProc: bigint, dst: bigint[], access: number, inherit: boolean, options: number): boolean;
  times(h: bigint, created: bigint[], exited: bigint[], kernel: bigint[], user: bigint[]): boolean;
  wait(h: bigint, ms: number): number;
  waitMany: ((n: number, handles: bigint[], all: boolean, ms: number) => number) & {
    async(n: number, handles: bigint[], all: boolean, ms: number, cb: (err: unknown, r: number) => void): void;
  };
  lastError(): number;
  toMap(dst: bigint, src: Uint8Array, n: number): unknown;
  fromMap(dst: Uint8Array, src: bigint, n: number): unknown;
  move(dst: bigint, src: bigint, n: number): unknown;
  alignedAlloc(bytes: number, align: number): unknown;
  initList(head: unknown): void;
  flushList(head: unknown): unknown;
}

let native: Native | null = null;
let fenceHead: unknown = null;

function api(): Native {
  if (native) return native;
  const k = koffi().load('kernel32.dll');
  const c = koffi().load('ucrtbase.dll');
  native = {
    createMapping: k.func('uint64 __stdcall CreateFileMappingW(intptr file, void *sa, uint32 protect, uint32 hi, uint32 lo, void *name)') as Native['createMapping'],
    map: k.func('void * __stdcall MapViewOfFile(uint64 h, uint32 access, uint32 hi, uint32 lo, size_t bytes)') as Native['map'],
    unmap: k.func('bool __stdcall UnmapViewOfFile(void *view)') as Native['unmap'],
    close: k.func('bool __stdcall CloseHandle(uint64 h)') as Native['close'],
    createEvent: k.func('uint64 __stdcall CreateEventW(void *sa, bool manual, bool initial, void *name)') as Native['createEvent'],
    setEvent: k.func('bool __stdcall SetEvent(uint64 h)') as Native['setEvent'],
    openProcess: k.func('uint64 __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)') as Native['openProcess'],
    self: k.func('uint64 __stdcall GetCurrentProcess()') as Native['self'],
    duplicate: k.func('bool __stdcall DuplicateHandle(uint64 srcProc, uint64 src, uint64 dstProc, _Out_ uint64 *dst, uint32 access, bool inherit, uint32 options)') as Native['duplicate'],
    times: k.func('bool __stdcall GetProcessTimes(uint64 h, _Out_ uint64 *created, _Out_ uint64 *exited, _Out_ uint64 *kernel, _Out_ uint64 *user)') as Native['times'],
    wait: k.func('uint32 __stdcall WaitForSingleObject(uint64 h, uint32 ms)') as Native['wait'],
    waitMany: k.func('uint32 __stdcall WaitForMultipleObjects(uint32 n, uint64 *handles, bool all, uint32 ms)') as Native['waitMany'],
    lastError: k.func('uint32 __stdcall GetLastError()') as Native['lastError'],
    toMap: c.func('void * memcpy(uintptr dst, const uint8 *src, size_t n)') as Native['toMap'],
    fromMap: c.func('void * memcpy(_Out_ uint8 *dst, uintptr src, size_t n)') as Native['fromMap'],
    move: c.func('void * memcpy(uintptr dst, uintptr src, size_t n)') as Native['move'],
    alignedAlloc: c.func('void * _aligned_malloc(size_t bytes, size_t align)') as Native['alignedAlloc'],
    initList: k.func('void __stdcall InitializeSListHead(void *head)') as Native['initList'],
    flushList: k.func('void * __stdcall InterlockedFlushSList(void *head)') as Native['flushList'],
  };
  return native;
}

// 映射着的一段共享内存
export class MappedMemory implements Memory {
  readonly size: number;
  readonly handle: bigint;             // 段的句柄(本进程里的)
  private view: unknown;
  private readonly addr: bigint;

  private constructor(handle: bigint, view: unknown, size: number) {
    this.handle = BigInt(handle);   // koffi 把放得进 number 的 uint64 读成 number
    this.view = view;
    this.size = size;
    this.addr = koffi().address(view);
  }

  // 建一段 size 字节的不命名共享内存并映射；失败时抛出
  static create(size: number): MappedMemory {
    const n = api();
    const h = n.createMapping(INVALID_HANDLE, null, PAGE_READWRITE, Math.floor(size / 2 ** 32), size >>> 0, null);
    if (!h) throw new Error(`CreateFileMappingW 失败 ${n.lastError()}`);
    return MappedMemory.open(h, size);
  }

  // 映射已有的段(别的进程复制过来的句柄)；失败时关掉句柄并抛出
  static open(handle: bigint, size: number): MappedMemory {
    const n = api();
    const view = n.map(handle, FILE_MAP_ALL_ACCESS, 0, 0, size);
    if (!view) {
      const err = n.lastError();
      n.close(handle);
      throw new Error(`MapViewOfFile 失败 ${err}`);
    }
    return new MappedMemory(handle, view, size);
  }

  u32(offset: number): number { return koffi().decode(this.view, offset, 'uint32') as number; }
  setU32(offset: number, value: number): void { koffi().encode(this.view, offset, 'uint32', value >>> 0); }
  read(offset: number, into: Uint8Array, length: number): void { if (length > 0) api().fromMap(into, this.addr + BigInt(offset), length); }
  write(offset: number, data: Uint8Array): void { if (data.length > 0) api().toMap(this.addr + BigInt(offset), data, data.length); }

  fence(): void {
    const n = api();
    if (!fenceHead) {
      fenceHead = n.alignedAlloc(SLIST_BYTES, SLIST_ALIGN);
      n.initList(fenceHead);
    }
    n.flushList(fenceHead);
  }

  // 映射的起始地址
  get address(): bigint {
    return this.addr;
  }

  // 解除映射并交出句柄(由调用方交给别的进程或关掉)，之后 close 不做什么；已解除映射时抛出
  detach(): bigint {
    if (!this.view) throw new Error('这一段已经解除映射');
    api().unmap(this.view);
    this.view = null;
    return this.handle;
  }

  // 解除映射并关掉句柄；再调、交出过句柄时不做什么
  close(): void {
    if (!this.view) return;
    const n = api();
    n.unmap(this.view);
    n.close(this.handle);
    this.view = null;
  }
}

// 原生内存之间拷 bytes 字节(两块不重叠)；地址和长度由调用方保证在各自映射着的范围里
export function copyBetween(dst: bigint, src: bigint, bytes: number): void {
  if (bytes > 0) api().move(dst, src, bytes);
}

// 段里的一张图：每行占 pitch 字节，其中前 row 字节是像素，共 rows 行
export interface Rows {
  pitch: number;
  row: number;
  rows: number;
}

// 只读地映射 handle 的段，把各行的像素依次拷进 into(至少 row × rows 字节)，再解除映射；
// 成功或失败都关掉 handle，失败时抛出
export function readRows(handle: bigint, shape: Rows, into: Uint8Array): void {
  const n = api();
  const { pitch, row, rows } = shape;
  try {
    if (into.length < row * rows) throw new Error(`缓冲 ${into.length} 字节，放不下 ${row * rows} 字节的像素`);
    const view = n.map(handle, FILE_MAP_READ, 0, 0, (rows - 1) * pitch + row);
    if (!view) throw new Error(`MapViewOfFile 失败 ${n.lastError()}`);
    try {
      const addr = koffi().address(view);
      if (pitch === row) n.fromMap(into, addr, row * rows);
      else for (let y = 0; y < rows; y++) n.fromMap(into.subarray(y * row, (y + 1) * row), addr + BigInt(y * pitch), row);
    } finally {
      n.unmap(view);
    }
  } finally {
    n.close(handle);
  }
}

// 自动复位的不命名事件
export function createEvent(): bigint {
  const n = api();
  const h = n.createEvent(null, false, false, null);
  if (!h) throw new Error(`CreateEventW 失败 ${n.lastError()}`);
  return h;
}
export const setEvent = (h: bigint): boolean => api().setEvent(h);
export const closeHandle = (h: bigint): boolean => api().close(h);

// 别的进程：能往里复制句柄、能等它退出；pid 对应的进程的创建时间不是 created(防 pid 被重用)时为 null
export interface Peer {
  handle: bigint;
  created: bigint;
}

// 按 pid 打开进程；打不开时为 null
export function openPeer(pid: number): Peer | null {
  const n = api();
  const h = n.openProcess(PROCESS_DUP_HANDLE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, false, pid);
  if (!h) return null;
  const created = [0n];
  if (!n.times(h, created, [0n], [0n], [0n])) {
    n.close(h);
    return null;
  }
  return { handle: h, created: BigInt(created[0] ?? 0n) };
}

// 进程退出了没有(进程句柄有信号)
export const exited = (peer: Peer): boolean => api().wait(peer.handle, 0) === WAIT_OBJECT_0;

// 把本进程的句柄复制进 peer，返回那边的句柄值；失败时为 null
export function duplicateTo(peer: Peer, handle: bigint): bigint | null {
  const n = api();
  const out = [0n];
  return n.duplicate(n.self(), handle, peer.handle, out, 0, false, DUPLICATE_SAME_ACCESS) ? BigInt(out[0] ?? 0n) : null;
}

// 把本进程里段的句柄交给 peer，那边只能读(FILE_MAP_READ)；本进程的这个句柄成功或失败都被关掉，调用方不能再用、不能再关。
// 返回那边的句柄值；失败时为 null
export function handOver(peer: Peer, handle: bigint): bigint | null {
  const n = api();
  const out = [0n];
  return n.duplicate(n.self(), handle, peer.handle, out, FILE_MAP_READ, false, DUPLICATE_CLOSE_SOURCE) ? BigInt(out[0] ?? 0n) : null;
}

// 关掉 peer 里的句柄(复制回本进程时让它关掉源句柄，再关掉复制回来的这个)；返回关掉没有
export function closeIn(peer: Peer, handle: bigint): boolean {
  const n = api();
  const out = [0n];
  if (!n.duplicate(peer.handle, handle, n.self(), out, 0, false, DUPLICATE_SAME_ACCESS | DUPLICATE_CLOSE_SOURCE)) return false;
  n.close(BigInt(out[0] ?? 0n));
  return true;
}

// 在 libuv 线程池里等几个事件之一，最多 ms 毫秒：返回有信号的那个的序号，超时或出错时为 -1
export function waitAny(handles: readonly bigint[], ms: number): Promise<number> {
  return new Promise(resolve => {
    api().waitMany.async(handles.length, [...handles], false, ms, (err, r) => {
      resolve(!err && r >= WAIT_OBJECT_0 && r < WAIT_OBJECT_0 + handles.length ? r - WAIT_OBJECT_0 : -1);
    });
  });
}
