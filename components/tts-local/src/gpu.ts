// 与游戏共用显卡：设置本进程的显卡调度优先级，读取整张显卡的显存占用(DXGI 提供总量，系统性能计数器提供各程序的总占用量)。

import koffi from 'koffi';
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

// {770aae78-f26f-4dba-a829-253c83d1b387} IDXGIFactory1
const IID_FACTORY1 = Buffer.from('78ae0a776ff2ba4da829253c83d1b387', 'hex');
const SLOT_RELEASE = 2;             // IUnknown::Release 在虚表里的序号
const SLOT_ENUM_ADAPTERS1 = 12;     // IDXGIFactory1::EnumAdapters1
const SLOT_GET_DESC1 = 10;          // IDXGIAdapter1::GetDesc1
const DESC1_BYTES = 312;            // DXGI_ADAPTER_DESC1 的大小，下面两个是它的字段的位置
const DESC1_MEMORY = 272;
const DESC1_LUID = 296;

const COUNTER = '\\GPU Adapter Memory(*)\\Dedicated Usage';
const PDH_LARGE = 0x400;            // 计数器的值按 64 位整数取
const PDH_MORE_DATA = 0x800007d2;   // 缓冲区不够大，需要的大小已经写回
const ITEM = struct('FoxPdhItem', { name: 'char16_t *', status: 'uint32_t', value: 'int64_t' });

type Pointer = bigint;

// 调 COM 对象虚表里第 slot 个方法
function method(self: Pointer, slot: number, args: string[], ...values: unknown[]): number {
  const table: unknown = koffi.decode(self, 'void *');
  const fn: unknown = koffi.decode(table, slot * PTR_SIZE, 'void *');
  return koffi.call(fn, koffi.proto('int32_t', ['void *', ...args]), self, ...values) as number;
}

// 专用显存最大的显卡：显存字节数及其在性能计数器中的名称前缀
function biggestAdapter(): { total: number; instance: string } | null {
  const out = Buffer.alloc(PTR_SIZE);
  const create = loadLib('dxgi.dll').func('CreateDXGIFactory1', 'int32_t', ['const void *', 'void *']);
  if ((create(IID_FACTORY1, out) as number) !== 0) return null;
  const factory = out.readBigUInt64LE();
  let best: { total: number; instance: string } | null = null;
  for (let i = 0; method(factory, SLOT_ENUM_ADAPTERS1, ['uint32_t', 'void *'], i, out) === 0; i++) {
    const adapter = out.readBigUInt64LE();
    const desc = Buffer.alloc(DESC1_BYTES);
    if (method(adapter, SLOT_GET_DESC1, ['void *'], desc) === 0) {
      const total = Number(desc.readBigUInt64LE(DESC1_MEMORY));
      const hex = (at: number): string => desc.readUInt32LE(at).toString(16).padStart(8, '0');
      if (total > (best?.total ?? 0)) best = { total, instance: `luid_0x${hex(DESC1_LUID + 4)}_0x${hex(DESC1_LUID)}_` };
    }
    method(adapter, SLOT_RELEASE, []);
  }
  method(factory, SLOT_RELEASE, []);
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
