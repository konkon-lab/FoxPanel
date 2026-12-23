// COM 的调用：建对象、按虚表槽位调方法、查接口、释放；给 TSF 的回调对象(ComCallbacks)。只在 64 位 Windows 上用。

import koffi from 'koffi';
import { IUnknown } from './tsf-slots.ts';

// 接口指针、窗口句柄等原生指针
export type Pointer = bigint;

const ole = koffi.load('ole32.dll');
const init = ole.func('int32_t CoInitializeEx(void *reserved, uint32_t mode)');
const uninit = ole.func('void CoUninitialize()');
const create = ole.func('int32_t CoCreateInstance(const void *clsid, void *outer, uint32_t clsctx, const void *iid, void *out)');
const unknown = guid('00000000-0000-0000-c000-000000000046');

// GUID 的文字写法 → 内存里的 16 个字节
export function guid(value: string): Buffer {
  const bytes = Buffer.from(value.replaceAll('-', ''), 'hex');
  bytes.subarray(0, 4).reverse();
  bytes.subarray(4, 6).reverse();
  bytes.subarray(6, 8).reverse();
  return bytes;
}

// 内存里的 16 个字节 → GUID 的文字写法(小写)
export function guidText(bytes: Uint8Array): string {
  const b = Buffer.from(bytes);
  b.subarray(0, 4).reverse();
  b.subarray(4, 6).reverse();
  b.subarray(6, 8).reverse();
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// HRESULT 表示失败时抛出，错误中包含调用名称
export function check(code: number, action: string): void {
  if (code < 0) throw new Error(`${action} (0x${(code >>> 0).toString(16)})`);
}

// 当前线程进入单线程套间，返回退出函数
export function apartment(): () => void {
  check(init(null, 2) as number, 'CoInitializeEx');
  return () => { uninit(); };
}

const signatures = new Map<string, ReturnType<typeof koffi.proto>>();

// COM 接口的第一个指针指向虚表，虚表中的方法都以接口自身为首个参数。slot 是方法在虚表里的序号，取自 tsf-slots.ts 的各接口
export function method(self: Pointer, slot: number, args: string[], ...values: unknown[]): number {
  const key = args.join(',');
  let signature = signatures.get(key);
  if (!signature) {
    signature = koffi.proto('int32_t', ['void *', ...args]);
    signatures.set(key, signature);
  }
  const table: unknown = koffi.decode(self, 'void *');
  const fn: unknown = koffi.decode(table, slot * 8, 'void *');
  return koffi.call(fn, signature, self, ...values) as number;
}

// 建一个进程内的 COM 对象，返回它的 iid 接口
export function instance(clsid: Buffer, iid: Buffer): Pointer {
  const out = Buffer.alloc(8);
  check(create(clsid, null, 1, iid, out) as number, 'CoCreateInstance');
  return out.readBigUInt64LE();
}

// QueryInterface：对象没有这个接口时返回 0
export function query(self: Pointer, iid: Buffer): Pointer {
  const out = Buffer.alloc(8);
  return method(self, IUnknown.QueryInterface, ['void *', 'void *'], iid, out) === 0 ? out.readBigUInt64LE() : 0n;
}

export function release(self: Pointer): void {
  if (self) method(self, IUnknown.Release, []);
}

// 一个接口的方法在虚表里的序号(tsf-slots.ts 的一项)
type Slots = Readonly<Record<string, number>> & typeof IUnknown;
type Callback = readonly [args: string[], invoke: (...args: Pointer[]) => number];
// 一个接口除 IUnknown 三个方法之外的各方法的实现，按方法名给出，一个不少
type Callbacks<S extends Slots> = Readonly<Record<Exclude<keyof S, keyof typeof IUnknown>, Callback>>;

// COM 回调与其虚表都留在创建它们的 STA；断开 TSF 后才能注销回调。
export class ComCallbacks {
  private readonly objects = new Map<string, { address: Pointer; table: Buffer; object: Buffer }>();
  private readonly routines: Pointer[] = [];
  private base = 0n;
  private refs = 1;
  private error: unknown;

  // 建一个接口的虚表，返回接口指针；各方法按 slots 里的序号写入虚表
  interface<S extends Slots>(iid: Buffer, slots: S, callbacks: Callbacks<S>): Pointer {
    const common: Record<keyof typeof IUnknown, Callback> = {
      QueryInterface: [['void *', 'void *'], (_self, requested, out) => {
        const bytes = koffi.decode(requested, 'uint8_t', 16) as Uint8Array;
        const key = Buffer.from(bytes).toString('hex');
        const address = key === unknown.toString('hex') ? this.base : this.objects.get(key)?.address ?? 0n;
        koffi.encode(out, 'uint64_t', address);
        if (!address) return -2147467262;
        this.refs++;
        return 0;
      }],
      AddRef: [[], () => ++this.refs],
      Release: [[], () => --this.refs],
    };
    const all: Readonly<Record<string, Callback | undefined>> = { ...common, ...callbacks };
    const methods = Object.entries(slots);
    const table = Buffer.alloc(methods.length * 8);
    for (const [name, slot] of methods) {
      const callback = all[name];
      if (!callback) throw new Error(`未实现 ${name}`);
      const [args, invoke] = callback;
      const routine = koffi.register((...values: Pointer[]) => {
        try { return invoke(...values); } catch (e) {
          this.error ??= e;
          return -2147467259;
        }
      }, koffi.pointer(koffi.proto('int32_t', ['void *', ...args])));
      this.routines.push(routine);
      table.writeBigUInt64LE(routine, slot * 8);
    }
    const object = Buffer.alloc(8);
    object.writeBigUInt64LE(koffi.address(table));
    const address = koffi.address(object);
    this.base ||= address;
    this.objects.set(iid.toString('hex'), { address, table, object });
    return address;
  }

  check(): void {
    if (this.error === undefined) return;
    const error = this.error;
    this.error = undefined;
    throw error;
  }

  close(): void {
    for (const routine of this.routines) koffi.unregister(routine);
    this.routines.length = 0;
    this.objects.clear();
  }
}
