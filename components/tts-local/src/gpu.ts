// 与游戏共用显卡：设置本进程的显卡调度优先级，读取整张显卡的显存占用(DXGI 提供总量，系统性能计数器提供各程序的总占用量)。

import koffi from 'koffi';
import { check, Com, guid, releaseCom } from '../../_shared/d3d/com.ts';
import { loadLib, PTR_SIZE, struct } from '../../_shared/ffi.ts';
import { errorText } from '../../_shared/util.ts';

// 显卡的显存(字节)
export interface Memory {
  total: number;
  used: number;   // 各程序的总占用量
}

export interface Gpu {
  // 降低显卡调度优先级：启用时仅使用其他程序的剩余时间，显卡占满时可能无法获得时间；停用时与其他程序均分。无法设置时记录警告
  yield(on: boolean): void;
  memory(): Memory | null;   // 专用显存最大的显卡，各显卡均无专用显存时总量为 0；无法读取时记录警告，结果为 null
}

// 一块显卡：专用显存的字节数，在性能计数器中的名称前缀(小写)
export interface Adapter {
  total: number;
  instance: string;
}

// 使用的系统接口，测试时替换为模拟实现；出错时均抛出
export interface GpuSystem {
  adapters(): Adapter[];
  usage(): () => ReadonlyMap<string, number>;   // 打开性能计数器查询；每次调用返回各显卡当前占用的专用显存(名称小写 → 字节)
  priority(): (on: boolean) => void;            // 设置本进程的显卡调度优先级，on 与 Gpu.yield 相同
}

const PRIORITY_IDLE = 0;      // D3DKMT_SCHEDULINGPRIORITYCLASS：空闲
const PRIORITY_NORMAL = 2;    // 同上：正常

const IID_FACTORY4 = guid('1bc6ea02-ef36-464f-bf0c-21ca39e5168a');   // IDXGIFactory4
// 用到的 DXGI 接口的虚表顺序：IDXGIFactory4 取到 EnumAdapters1 为止，IDXGIAdapter1 是全部；test/d3d-abi.test.ts 拿 Windows SDK 头文件生成的虚表核对
export const FACTORY_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'SetPrivateData', 'SetPrivateDataInterface', 'GetPrivateData', 'GetParent',
  'EnumAdapters', 'MakeWindowAssociation', 'GetWindowAssociation', 'CreateSwapChain', 'CreateSoftwareAdapter', 'EnumAdapters1',
] as const;
export const ADAPTER_METHODS = [
  'QueryInterface', 'AddRef', 'Release', 'SetPrivateData', 'SetPrivateDataInterface', 'GetPrivateData', 'GetParent',
  'EnumOutputs', 'GetDesc', 'CheckInterfaceSupport', 'GetDesc1',
] as const;
const DESC1_BYTES = 312;           // DXGI_ADAPTER_DESC1 的大小，下面两个是它的字段的位置
const DESC1_MEMORY = 272;
const DESC1_LUID = 296;

const CREATE_FACTORY = 'int __stdcall CreateDXGIFactory1(const GUID *riid, _Out_ void **factory)';
const ENUM_ADAPTERS = 'int __stdcall EnumAdapters1(void *self, uint32 index, _Out_ void **adapter)';
const GET_DESC = 'int __stdcall AdapterGetDesc1(void *self, void *desc)';

const COUNTER = '\\GPU Adapter Memory(*)\\Dedicated Usage';
const PDH_LARGE = 0x400;            // 计数器的值按 64 位整数取
const PDH_MORE_DATA = 0x800007d2;   // 缓冲区不够大，需要的大小已经写回
const ITEM = struct('FoxPdhItem', { name: 'char16_t *', status: 'uint32_t', value: 'int64_t' });

// 本机的各块显卡
function listAdapters(): Adapter[] {
  const out: unknown[] = [null];
  check(loadLib('dxgi.dll').func(CREATE_FACTORY)(IID_FACTORY4, out), 'CreateDXGIFactory1');
  const factory = new Com(out[0], FACTORY_METHODS);
  const adapters: Adapter[] = [];
  try {
    // 枚举完时返回错误码，不视为出错
    for (let i = 0; factory.call('EnumAdapters1', ENUM_ADAPTERS, i, out) === 0; i++) {
      const adapter = new Com(out[0], ADAPTER_METHODS);
      const desc = Buffer.alloc(DESC1_BYTES);
      const result = adapter.call('GetDesc1', GET_DESC, desc);
      releaseCom(adapter.ptr);
      check(result, 'GetDesc1');
      const hex = (at: number): string => desc.readUInt32LE(at).toString(16).padStart(8, '0');
      adapters.push({ total: Number(desc.readBigUInt64LE(DESC1_MEMORY)), instance: `luid_0x${hex(DESC1_LUID + 4)}_0x${hex(DESC1_LUID)}_` });
    }
  } finally {
    releaseCom(factory.ptr);
  }
  return adapters;
}

// 打开常驻的性能计数器查询
function usageCounter(): () => Map<string, number> {
  const pdh = loadLib('pdh.dll');
  const handle = Buffer.alloc(PTR_SIZE);
  const ok = (code: unknown, what: string): void => { if (code !== 0) throw new Error(`${what} 0x${(Number(code) >>> 0).toString(16)}`); };
  ok(pdh.func('PdhOpenQueryW', 'uint32_t', ['void *', 'void *', 'void *'])(null, null, handle), 'PdhOpenQuery');
  const query = handle.readBigUInt64LE();
  ok(pdh.func('PdhAddEnglishCounterW', 'uint32_t', ['void *', 'str16', 'void *', 'void *'])(query, COUNTER, null, handle), 'PdhAddEnglishCounter');
  const counter = handle.readBigUInt64LE();
  const collect = pdh.func('PdhCollectQueryData', 'uint32_t', ['void *']);
  const read = pdh.func('PdhGetFormattedCounterArrayW', 'uint32_t', ['void *', 'uint32_t', koffi.inout('uint32_t *'), koffi.out('uint32_t *'), 'void *']);
  return () => {
    ok(collect(query), 'PdhCollectQueryData');
    const size = [0];
    const count = [0];
    const need = read(counter, PDH_LARGE, size, count, null) as number;
    if ((need >>> 0) !== PDH_MORE_DATA) ok(need, 'PdhGetFormattedCounterArray');
    const items = Buffer.alloc(size[0] ?? 0);
    ok(read(counter, PDH_LARGE, size, count, items), 'PdhGetFormattedCounterArray');
    const list = koffi.decode(items, koffi.array(ITEM, count[0] ?? 0)) as { name: string; value: number | bigint }[];
    return new Map(list.map(x => [x.name.toLowerCase(), Number(x.value)]));
  };
}

// 设置本进程的显卡调度优先级
function bindPriority(): (on: boolean) => void {
  const self: unknown = loadLib('kernel32.dll').func('GetCurrentProcess', 'void *', [])();
  const set = loadLib('gdi32.dll').func('D3DKMTSetProcessSchedulingPriorityClass', 'int32_t', ['void *', 'int']);
  return on => { check(set(self, on ? PRIORITY_IDLE : PRIORITY_NORMAL), 'D3DKMTSetProcessSchedulingPriorityClass'); };
}

// 读取专用显存最大的显卡的占用量；各显卡均无专用显存时总量和占用量均为 0
function openMemory(system: GpuSystem): () => Memory {
  const [card] = system.adapters().filter(a => a.total > 0).sort((a, b) => b.total - a.total);
  if (!card) return () => ({ total: 0, used: 0 });
  const usage = system.usage();
  return () => {
    const used = [...usage()].find(([name]) => name.startsWith(card.instance))?.[1];
    if (used === undefined) throw new Error(`no usage counter for ${card.instance}`);
    return { total: card.total, used };
  };
}

// 由系统接口实现 Gpu。系统接口每个进程仅打开一次，组件在进程内重新加载时复用(性能计数器查询打开后常驻)；
// 无法读取显存后不再读取，无法设置优先级时下一次仍尝试，警告每个进程各记录一次
export function gpuOn(system: GpuSystem): (log: (text: string) => void) => Gpu {
  let setPriority: ((on: boolean) => void) | null = null;
  let readMemory: (() => Memory | null) | null = null;
  let warned = false;   // 已记录无法设置优先级的警告
  return log => ({
    yield(on) {
      try {
        (setPriority ??= system.priority())(on);
      } catch (e) {
        if (!warned) log(`cannot set the GPU scheduling priority: ${errorText(e)}`);
        warned = true;
      }
    },
    memory() {
      try {
        return (readMemory ??= openMemory(system))();
      } catch (e) {
        readMemory = () => null;
        log(`cannot read GPU memory, models are loaded without checking it: ${errorText(e)}`);
        return null;
      }
    },
  });
}

export const windowsGpu = gpuOn({ adapters: listAdapters, usage: usageCounter, priority: bindPriority });
