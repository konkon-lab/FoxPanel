// 与游戏共用显卡：设置本进程的显卡调度优先级，读取整张显卡的显存占用(DXGI 提供总量，系统性能计数器提供各程序的总占用量)。

import koffi from 'koffi';
import { Com, guid, releaseCom } from '../../_shared/d3d/com.ts';
import { loadLib, PTR_SIZE, struct } from '../../_shared/ffi.ts';
import { errorText } from '../../_shared/util.ts';

// 显卡的显存(字节)
export interface Memory {
  total: number;
  used: number;   // 各程序的总占用量
}

export interface Gpu {
  // 降低显卡调度优先级：启用时仅使用其他程序的剩余时间，显卡占满时可能无法获得时间；停用时与其他程序均分。无法设置时返回 false
  yield(on: boolean): boolean;
  memory(): Memory | null;   // 专用显存最大的显卡；无法读取时为 null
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

const COUNTER ='\\GPU Adapter Memory(*)\\Dedicated Usage';
const PDH_LARGE = 0x400;            // 计数器的值按 64 位整数取
const PDH_MORE_DATA = 0x800007d2;   // 缓冲区不够大，需要的大小已经写回
const ITEM = struct('FoxPdhItem', { name: 'char16_t *', status: 'uint32_t', value: 'int64_t' });

// 专用显存最大的显卡：显存字节数及其在性能计数器中的名称前缀
function biggestAdapter(): { total: number; instance: string } | null {
  const out: unknown[] = [null];
  if (loadLib('dxgi.dll').func(CREATE_FACTORY)(IID_FACTORY4, out) !== 0) return null;
  const factory = new Com(out[0], FACTORY_METHODS);
  let best: { total: number; instance: string } | null = null;
  // 枚举完时返回错误码，不视为出错
  for (let i = 0; factory.call('EnumAdapters1', ENUM_ADAPTERS, i, out) === 0; i++) {
    const adapter = new Com(out[0], ADAPTER_METHODS);
    const desc = Buffer.alloc(DESC1_BYTES);
    if (adapter.call('GetDesc1', GET_DESC, desc) === 0) {
      const total = Number(desc.readBigUInt64LE(DESC1_MEMORY));
      const hex = (at: number): string => desc.readUInt32LE(at).toString(16).padStart(8, '0');
      if (total > (best?.total ?? 0)) best = { total, instance: `luid_0x${hex(DESC1_LUID + 4)}_0x${hex(DESC1_LUID)}_` };
    }
    releaseCom(adapter.ptr);
  }
  releaseCom(factory.ptr);
  return best;
}

// 常驻的性能计数器查询：每次调用返回各显卡当前占用的专用显存(名字小写 → 字节)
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

// 设本进程的显卡调度优先级
function bindPriority(): (on: boolean) => boolean {
  const self: unknown = loadLib('kernel32.dll').func('GetCurrentProcess', 'void *', [])();
  const set = loadLib('gdi32.dll').func('D3DKMTSetProcessSchedulingPriorityClass', 'int32_t', ['void *', 'int']);
  return on => set(self, on ? PRIORITY_IDLE : PRIORITY_NORMAL) === 0;
}

// 读取专用显存最大的显卡的占用量
function openMemory(): () => Memory | null {
  const card = biggestAdapter();
  const usage = usageCounter();
  return () => {
    if (!card) return null;
    const used = [...usage()].find(([name]) => name.startsWith(card.instance))?.[1];
    return used === undefined ? null : { total: card.total, used };
  };
}

// 性能计数器查询打开后常驻，故每个进程仅打开一次：组件在进程内重新加载时复用同一查询
let setPriority: ((on: boolean) => boolean) | null = null;
let readMemory: (() => Memory | null) | null = null;

// 实际显卡实现；log 记录无法读取显存的原因，每个进程仅记录一次
export function windowsGpu(log: (text: string) => void): Gpu {
  return {
    yield: on => (setPriority ??= bindPriority())(on),
    memory() {
      try {
        return (readMemory ??= openMemory())();
      } catch (e) {
        readMemory = () => null;
        log(`cannot read GPU memory: ${errorText(e)}`);
        return null;
      }
    },
  };
}
