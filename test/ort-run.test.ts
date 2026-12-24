// ONNX Runtime 的调用(components/screen-translate/src/ort.ts 的 loadRuntime)：用假的 koffi 记下对函数表的每次调用，
// 核对创建的每个对象(会话选项、会话、张量、形状信息、状态、名字)在成功和出错时均恰好释放一次。不加载原生库。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { ORT_API_METHODS, ORT_API_VERSION } from '../components/screen-translate/src/ort-api.ts';
import { BASE_METHODS, CRT_DLL, directmlDll, ENTRY_PROTO, MEMCPY_PROTO, loadRuntime, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, ORT_ENABLE_ALL, ORT_LOGGING_LEVEL_ERROR, ORT_SEQUENTIAL, PROTOS } from '../components/screen-translate/src/ort.ts';

const PTR_SIZE = 8;   // 函数表每项的字节数

// 假运行库里的一个对象
interface Handle { kind: string; data?: Float32Array; text?: string; code?: number }
// 函数表里的一项
interface Entry { table: 'base' | 'api'; name: string }

interface Faults {
  noApi?: boolean;                // GetApi 回空指针
  directml?: string;              // 加载 DirectML.dll 出这个错
  append?: string;                // SessionOptionsAppendExecutionProvider 出这个错
  session?: string;               // CreateSession 出这个错
  run?: string;                   // Run 出这个错
  inputs?: number;                // 模型的输入个数
  outputType?: number;            // 输出张量的元素类型
  output?: { dims: number[]; data: number[] };
}

let worlds = 0;
let latest: { calls: string[]; live: Set<Handle> } | null = null;   // 最近打开的实例

// 模拟运行库：calls 为对函数表的调用(函数名)，live 为已创建未释放的对象，twice 为重复释放或未创建即释放的对象，
// loads 为每次加载的 DLL 的文件名和库句柄的弱引用
function world(faults: Faults = {}) {
  const dll = path.join(`fake-${++worlds}`, 'onnxruntime.dll');   // 已加载的库按路径缓存，各实例使用不同路径
  const calls: string[] = [];
  const live = new Set<Handle>();
  const twice: string[] = [];
  const loads: { name: string; lib: WeakRef<object> }[] = [];
  const types = new Set<string>();   // 已定义的函数原型的名字
  const seen: { api?: unknown; level?: unknown; threads?: unknown[]; path?: unknown; shape?: unknown; bytes?: unknown } = {};
  const make = (kind: string, more: Partial<Handle> = {}): Handle => {
    const handle = { kind, ...more };
    live.add(handle);
    return handle;
  };
  const drop = (handle: unknown): void => {
    if (!live.delete(handle as Handle)) twice.push((handle as Handle | null)?.kind ?? 'null');
  };
  const status = (text: string): Handle => make('status', { text, code: 7 });
  // 最后一个参数是输出：写进它的第一格
  const give = (args: unknown[], value: unknown): null => {
    const box = args.at(-1);
    assert.ok(Array.isArray(box));
    box[0] = value;
    return null;
  };
  const base = { table: 'base' };
  const api = { table: 'api' };
  const allocator = { kind: 'allocator' };
  let output = faults.output ?? { dims: [1, 2, 2], data: [1, 2, 3, 4] };

  const functions: Record<string, (...args: unknown[]) => unknown> = {
    GetVersionString: () => '1.24.4',
    GetApi: version => {
      seen.api = version;
      return faults.noApi ? null : api;
    },
    GetErrorMessage: s => (s as Handle).text,
    GetErrorCode: s => (s as Handle).code,
    CreateEnv: (level, _logid, box) => {
      seen.level = level;
      return give([box], make('env'));
    },
    CreateCpuMemoryInfo: (...args) => give(args, make('memory')),
    GetAllocatorWithDefaultOptions: (...args) => give(args, allocator),
    CreateSessionOptions: (...args) => give(args, make('options')),
    SetIntraOpNumThreads: (_options, n) => { (seen.threads ??= []).push('intra', n); return null; },
    SetInterOpNumThreads: (_options, n) => { (seen.threads ??= []).push('inter', n); return null; },
    SetSessionGraphOptimizationLevel: (_options, level) => { (seen.threads ??= []).push('level', level); return null; },
    SetSessionExecutionMode: (_options, mode) => { (seen.threads ??= []).push('mode', mode); return null; },
    DisableMemPattern: () => { (seen.threads ??= []).push('no pattern'); return null; },
    SessionOptionsAppendExecutionProvider: (options, name, keys, values, count) => {
      assert.ok(live.has(options as Handle));
      (seen.threads ??= []).push(name, keys, values, count);
      return faults.append === undefined ? null : status(faults.append);
    },
    CreateSession: (env, path, options, box) => {
      assert.ok(live.has(env as Handle) && live.has(options as Handle));
      seen.path = path;
      return faults.session === undefined ? give([box], make('session')) : status(faults.session);
    },
    SessionGetInputCount: (...args) => give(args, BigInt(faults.inputs ?? 1)),
    SessionGetOutputCount: (...args) => give(args, 1n),
    SessionGetInputName: (...args) => give(args, make('name', { text: 'x' })),
    SessionGetOutputName: (...args) => give(args, make('name', { text: 'y' })),
    AllocatorFree: (a, p) => {
      assert.equal(a, allocator);
      drop(p);
      return null;
    },
    CreateTensorWithDataAsOrtValue: (memory, data, bytes, shape, rank, type, box) => {
      assert.ok(live.has(memory as Handle) && data instanceof Float32Array);
      assert.deepEqual([rank, type], [(shape as number[]).length, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT]);
      seen.shape = shape;
      seen.bytes = bytes;
      return give([box], make('value', { data }));
    },
    Run: (session, runOptions, inputNames, inputs, inputCount, outputNames, outputCount, results) => {
      assert.ok(live.has(session as Handle));
      assert.deepEqual([runOptions, inputNames, inputCount, outputNames, outputCount], [null, ['x'], 1, ['y'], 1]);
      assert.ok(Array.isArray(inputs) && live.has(inputs[0] as Handle));
      return faults.run === undefined ? give([results], make('value', { data: new Float32Array(output.data) })) : status(faults.run);
    },
    GetTensorTypeAndShape: (value, box) => {
      assert.ok(live.has(value as Handle));
      return give([box], make('info'));
    },
    GetTensorElementType: (...args) => give(args, faults.outputType ?? ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT),
    GetDimensionsCount: (...args) => give(args, BigInt(output.dims.length)),
    GetDimensions: (_info, raw, rank) => {
      assert.ok(Array.isArray(raw) && rank === output.dims.length);
      for (const [i, d] of output.dims.entries()) raw[i] = BigInt(d);
      return null;
    },
    GetTensorMutableData: (value, box) => give([box], { kind: 'memory of', value }),
  };
  for (const kind of ['Env', 'Status', 'MemoryInfo', 'Session', 'Value', 'TensorTypeAndShapeInfo', 'SessionOptions']) {
    functions[`Release${kind}`] = p => { drop(p); };
  }

  const koffi = {
    load(file: string) {
      if (path.basename(file) === 'DirectML.dll') {
        assert.equal(file, directmlDll(dll));
        calls.push('load DirectML');
        if (faults.directml !== undefined) throw new Error(faults.directml);
      }
      // memcpy：源是输出张量的内存，目标是普通内存里的 Float32Array，复制 size 字节。
      // C 运行库按路径缓存，各实例共用第一次加载的函数，所以函数转到最近打开的实例
      if (file === CRT_DLL) {
        return {
          func: (decl: string) => {
            assert.equal(decl, MEMCPY_PROTO);
            return (dst: Float32Array, src: { kind: string; value?: Handle }, size: number) => {
              const { calls, live } = latest ?? assert.fail('no runtime is open');
              calls.push('memcpy');
              assert.ok(dst instanceof Float32Array && src.kind === 'memory of' && src.value && live.has(src.value));
              assert.equal(size, dst.byteLength);
              dst.set((src.value.data ?? new Float32Array(0)).subarray(0, size / 4));
              return dst;
            };
          },
        };
      }
      const lib = {
        func: (decl: string) => {
          assert.equal(decl, ENTRY_PROTO);
          assert.equal(file, dll);
          return () => base;
        },
      };
      loads.push({ name: path.basename(file), lib: new WeakRef(lib) });
      return lib;
    },
    decode(pointer: unknown, ...rest: unknown[]): unknown {
      if (pointer === base || pointer === api) {
        const [offset, type] = rest;
        assert.equal(type, 'void *');
        const index = Number(offset) / PTR_SIZE;
        const entry: Entry = pointer === base ? { table: 'base', name: BASE_METHODS[index] ?? '' } : { table: 'api', name: ORT_API_METHODS[index] ?? '' };
        return entry;
      }
      const handle = pointer as { kind: string; text?: string };
      assert.equal(handle.kind, 'name');
      assert.deepEqual(rest, ['char', -1]);
      assert.ok(live.has(handle as Handle));
      return handle.text;
    },
    // 同名的原型不能重复定义
    proto(decl: string): { decl: string } {
      const name = /(\w+)\s*\(/.exec(decl)?.[1] ?? assert.fail(`bad prototype: ${decl}`);
      if (types.has(name)) throw new Error(`Duplicate type name '${name}'`);
      types.add(name);
      return { decl };
    },
    call(entry: Entry, type: { decl: string }, ...args: unknown[]): unknown {
      // 调用时传入的原型与该函数的原型一致
      if (entry.table === 'api') assert.equal(type.decl, PROTOS[entry.name as keyof typeof PROTOS]);
      calls.push(entry.name);
      const fn = functions[entry.name] ?? assert.fail(`unexpected call: ${entry.name}`);
      return fn(...args);
    },
  };
  const open = () => {
    latest = { calls, live };
    return loadRuntime(koffi as unknown as Parameters<typeof loadRuntime>[0], dll);
  };
  const setOutput = (next: { dims: number[]; data: number[] }): void => { output = next; };
  return { open, calls, seen, twice, loads, setOutput, kinds: (): string[] => [...live].map(h => h.kind).sort(), count: (name: string): number => calls.filter(c => c === name).length };
}

const INPUT = { data: new Float32Array([1, 2, 3, 4, 5, 6]), dims: [1, 3, 1, 2] };

test('运行一次模型：创建的选项、张量、形状信息、名字各释放一次；关闭模型时释放会话，关闭运行库时释放环境', () => {
  const w = world();
  const runtime = w.open();
  assert.equal(runtime.version, '1.24.4');
  assert.deepEqual([w.seen.level, w.seen.api], [ORT_LOGGING_LEVEL_ERROR, ORT_API_VERSION]);
  assert.deepEqual(w.kinds(), ['env', 'memory']);
  const net = runtime.open('C:/models/det.onnx', 4, false);
  assert.deepEqual([w.seen.path, w.seen.threads], ['C:/models/det.onnx', ['intra', 4, 'inter', 1, 'level', ORT_ENABLE_ALL]]);
  assert.deepEqual(w.kinds(), ['env', 'memory', 'session']);
  assert.deepEqual([w.count('ReleaseSessionOptions'), w.count('AllocatorFree')], [1, 2]);
  w.calls.length = 0;
  const out = net.run(INPUT);
  assert.deepEqual([out.dims, [...out.data]], [[1, 2, 2], [1, 2, 3, 4]]);
  assert.deepEqual([w.seen.shape, w.seen.bytes], [[1, 3, 1, 2], 24]);
  assert.deepEqual(w.calls, [
    'CreateTensorWithDataAsOrtValue', 'Run', 'GetTensorTypeAndShape', 'GetTensorElementType', 'GetDimensionsCount', 'GetDimensions',
    'GetTensorMutableData', 'memcpy', 'ReleaseTensorTypeAndShapeInfo', 'ReleaseValue', 'ReleaseValue',
  ]);
  assert.deepEqual(w.kinds(), ['env', 'memory', 'session']);
  net.run(INPUT);
  assert.deepEqual(w.kinds(), ['env', 'memory', 'session']);
  net.close();
  net.close();
  assert.deepEqual([w.kinds(), w.count('ReleaseSession')], [['env', 'memory'], 1]);
  assert.throws(() => net.run(INPUT), /the model is closed/);
  runtime.close();
  assert.deepEqual([w.kinds(), w.twice], [[], []]);
  assert.deepEqual(w.calls.slice(-2), ['ReleaseMemoryInfo', 'ReleaseEnv']);
});

test('输出复制进本模型共用的缓冲区：较小的输出用其前段，较大的输出换一块够大的并留作此后使用；各模型的缓冲区互不相干', () => {
  const w = world();
  const runtime = w.open();
  const net = runtime.open('rec.onnx', 2, false);
  const other = runtime.open('det.onnx', 2, false);
  const first = net.run(INPUT).data;
  const elsewhere = other.run(INPUT).data;
  assert.notEqual(elsewhere.buffer, first.buffer);
  w.setOutput({ dims: [1, 2], data: [7, 8] });
  const smaller = net.run(INPUT).data;
  assert.deepEqual([smaller.buffer === first.buffer, [...smaller], [...first]], [true, [7, 8], [7, 8, 3, 4]]);
  assert.deepEqual([...elsewhere], [1, 2, 3, 4]);
  w.setOutput({ dims: [6], data: [1, 2, 3, 4, 5, 6] });
  const larger = net.run(INPUT).data;
  assert.deepEqual([larger.buffer === first.buffer, [...larger]], [false, [1, 2, 3, 4, 5, 6]]);
  w.setOutput({ dims: [3], data: [9, 9, 9] });
  assert.equal(net.run(INPUT).data.buffer, larger.buffer);
});

test('运行库的接口版本不够时抛出', () => {
  assert.throws(() => world({ noApi: true }).open(), new RegExp(`onnxruntime\\.dll is 1\\.24\\.4, API ${ORT_API_VERSION} is needed`));
});

test('用处理器的会话：仅设置线程数和图优化，不修改执行方式、内存规划和执行提供程序', () => {
  const w = world();
  w.open().open('det.onnx', 4, false);
  assert.deepEqual(w.calls, [
    'GetVersionString', 'GetApi', 'CreateEnv', 'CreateCpuMemoryInfo', 'GetAllocatorWithDefaultOptions',
    'CreateSessionOptions', 'SetIntraOpNumThreads', 'SetInterOpNumThreads', 'SetSessionGraphOptimizationLevel', 'CreateSession', 'ReleaseSessionOptions',
    'SessionGetInputCount', 'SessionGetOutputCount', 'SessionGetInputName', 'AllocatorFree', 'SessionGetOutputName', 'AllocatorFree',
  ]);
});

test('用显卡的会话：创建会话前将算子设为顺序执行、关闭内存规划、添加 DirectML，选用高性能显卡', () => {
  const w = world();
  const runtime = w.open();
  const net = runtime.open('det.onnx', 4, true);
  assert.deepEqual(w.seen.threads, [
    'intra', 4, 'inter', 1, 'level', ORT_ENABLE_ALL, 'mode', ORT_SEQUENTIAL, 'no pattern',
    'DML', ['performance_preference', 'device_filter'], ['high_performance', 'gpu'], 2,
  ]);
  assert.ok(w.calls.indexOf('SessionOptionsAppendExecutionProvider') < w.calls.indexOf('CreateSession'));
  assert.deepEqual([...net.run(INPUT).data], [1, 2, 3, 4]);
  net.close();
  runtime.close();
  assert.deepEqual([w.kinds(), w.twice], [[], []]);
});

test('每个 DLL 只加载一次，库句柄始终保留：句柄被回收会卸载 DLL', async () => {
  const w = world();
  const runtime = w.open();
  for (const file of ['det.onnx', 'rec.onnx']) runtime.open(file, 4, true).close();
  runtime.close();
  // 弱引用的对象在当前任务结束之后才能回收
  await delay(0);
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
  assert.deepEqual(w.loads.map(({ name, lib }) => [name, lib.deref() !== undefined]), [['onnxruntime.dll', true], ['DirectML.dll', true]]);
});

test('DirectML 无法加载：抛出加载失败的原因，不添加执行提供程序、不创建会话，释放会话选项', () => {
  const w = world({ directml: 'Failed to load shared library' });
  assert.throws(() => w.open().open('det.onnx', 4, true), { message: 'Failed to load shared library' });
  assert.deepEqual([w.count('load DirectML'), w.count('SessionOptionsAppendExecutionProvider'), w.count('CreateSession')], [1, 0, 0]);
  assert.deepEqual([w.kinds(), w.twice], [['env', 'memory'], []]);
});

test('无法添加 DirectML：抛出运行库返回的原因，不创建会话，释放状态和会话选项', () => {
  const w = world({ append: 'DML execution provider is not supported in this build.' });
  const runtime = w.open();
  assert.throws(() => runtime.open('det.onnx', 4, true), { message: 'onnxruntime SessionOptionsAppendExecutionProvider: DML execution provider is not supported in this build. (7)' });
  assert.equal(w.count('CreateSession'), 0);
  assert.deepEqual([w.kinds(), w.twice], [['env', 'memory'], []]);
});

test('会话创建失败：错误包含运行库返回的文字和代码，释放状态和会话选项', () => {
  const w = world({ session: 'Load model failed. File doesn\'t exist' });
  const runtime = w.open();
  assert.throws(() => runtime.open('missing.onnx', 2, false), { message: 'onnxruntime CreateSession: Load model failed. File doesn\'t exist (7)' });
  assert.deepEqual(w.calls.slice(-5), ['CreateSession', 'GetErrorMessage', 'GetErrorCode', 'ReleaseStatus', 'ReleaseSessionOptions']);
  assert.deepEqual([w.kinds(), w.twice], [['env', 'memory'], []]);
});

test('模型并非单输入、单输出：释放会话', () => {
  const w = world({ inputs: 2 });
  const runtime = w.open();
  assert.throws(() => runtime.open('two.onnx', 2, false), /two\.onnx has 2 inputs and 1 outputs, one of each is needed/);
  assert.deepEqual([w.kinds(), w.twice, w.count('ReleaseSession'), w.count('ReleaseSessionOptions')], [['env', 'memory'], [], 1, 1]);
});

test('Run 出错：释放状态和输入张量，会话可继续使用', () => {
  const w = world({ run: 'Invalid input shape' });
  const net = w.open().open('det.onnx', 2, false);
  w.calls.length = 0;
  assert.throws(() => net.run(INPUT), { message: 'onnxruntime Run: Invalid input shape (7)' });
  assert.deepEqual(w.calls, ['CreateTensorWithDataAsOrtValue', 'Run', 'GetErrorMessage', 'GetErrorCode', 'ReleaseStatus', 'ReleaseValue']);
  assert.deepEqual([w.kinds(), w.twice], [['env', 'memory', 'session'], []]);
});

test('输出不是 float32：释放形状信息、输出张量和输入张量', () => {
  const w = world({ outputType: 7 });
  const net = w.open().open('det.onnx', 2, false);
  w.calls.length = 0;
  assert.throws(() => net.run(INPUT), /the output element type is 7, float32 is needed/);
  assert.deepEqual(w.calls, ['CreateTensorWithDataAsOrtValue', 'Run', 'GetTensorTypeAndShape', 'GetTensorElementType', 'ReleaseTensorTypeAndShapeInfo', 'ReleaseValue', 'ReleaseValue']);
  assert.deepEqual([w.kinds(), w.twice], [['env', 'memory', 'session'], []]);
});

test('输入的个数填不满形状时不建张量；没有元素的输出是空数组', () => {
  const w = world({ output: { dims: [0, 5], data: [] } });
  const net = w.open().open('rec.onnx', 2, false);
  w.calls.length = 0;
  assert.throws(() => net.run({ data: new Float32Array(5), dims: [1, 3, 1, 2] }), /5 values do not fill \[1, 3, 1, 2\]/);
  assert.deepEqual(w.calls, []);
  const out = net.run(INPUT);
  assert.deepEqual([out.dims, out.data.length], [[0, 5], 0]);
  assert.deepEqual([w.kinds(), w.twice], [['env', 'memory', 'session'], []]);
});
