// ONNX Runtime 的 C 接口：加载 onnxruntime.dll，取 OrtApi 函数表，建用处理器或显卡(DirectML)的会话，运行单输入、单输出的 float32 模型。
// 函数表里第 i 个函数在偏移 i × PTR_SIZE 处，顺序在 ort-api.ts(由头文件生成)；下面手写的原型由 test/ort-abi.test.ts 对头文件核对。
// koffi 作参数传入：这个文件在工作线程里用，那里的 koffi 是按主线程给的地址加载的。Run 为同步调用，会阻塞调用线程。

import path from 'node:path';
import type koffiType from 'koffi';
import type { LibraryHandle, TypeObject } from 'koffi';
import { ORT_API_METHODS, ORT_API_VERSION } from './ort-api.ts';

type Koffi = typeof koffiType;
type Method = (typeof ORT_API_METHODS)[number];

const PTR_SIZE = 8;   // 64 位进程里一个指针的字节数(函数表每项的大小)

// 用显卡时交给运行库的执行提供程序的名字和选项：仅使用显卡，存在多块显卡时使用性能较高者
export const DIRECTML = 'DML';
export const DIRECTML_OPTIONS = { performance_preference: 'high_performance', device_filter: 'gpu' } as const;
// 和运行库放在一起的 DirectML.dll。运行库自己加载它，任何位置均无法加载时整个进程将崩溃，所以建会话前在这里加载一次，加载不了时抛出
export const directmlDll = (dll: string): string => path.join(path.dirname(dll), 'DirectML.dll');

// 头文件里的枚举值
export const ORT_LOGGING_LEVEL_ERROR = 3;                   // OrtLoggingLevel：只记错误和更重的(运行库的日志写到标准错误)
export const ORT_ENABLE_ALL = 99;                           // GraphOptimizationLevel：图优化全开
export const ORT_SEQUENTIAL = 0;                            // ExecutionMode：算子依次执行
export const ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT = 1;       // ONNXTensorElementDataType：float32
export const OrtArenaAllocator = 1;                         // OrtAllocatorType
export const OrtMemTypeDefault = 0;                         // OrtMemType

// dll 导出的入口函数
export const ENTRY_PROTO = 'void *__stdcall OrtGetApiBase()';
// 复制输出张量用的 C 运行库函数：目标是普通内存里的 Float32Array，koffi 直接传入它的地址
export const CRT_DLL = 'ucrtbase.dll';
export const MEMCPY_PROTO = 'void *memcpy(void *dst, const void *src, size_t size)';
// OrtApiBase 里的函数名，按声明顺序(第 i 个在偏移 i × PTR_SIZE 处)
export const BASE_METHODS = ['GetApi', 'GetVersionString'] as const;
export const BASE_PROTOS = {
  GetApi: 'void *__stdcall Ort_GetApi(uint32_t version)',
  GetVersionString: 'const char *__stdcall Ort_GetVersionString()',
} as const satisfies Record<(typeof BASE_METHODS)[number], string>;
// OrtApi 里用到的函数 → 声明。返回 void * 的是 OrtStatus *：空指针是成功。括号前的名字是整个进程共用的命名类型，各条不重名
export const PROTOS = {
  GetErrorCode: 'int __stdcall Ort_GetErrorCode(void *status)',
  GetErrorMessage: 'const char *__stdcall Ort_GetErrorMessage(void *status)',
  CreateEnv: 'void *__stdcall Ort_CreateEnv(int level, const char *logid, _Out_ void **out)',
  CreateSession: 'void *__stdcall Ort_CreateSession(void *env, str16 path, void *options, _Out_ void **out)',
  Run: 'void *__stdcall Ort_Run(void *session, void *runOptions, const char **inputNames, void **inputs, size_t inputCount, const char **outputNames, size_t outputCount, _Inout_ void **outputs)',
  CreateSessionOptions: 'void *__stdcall Ort_CreateSessionOptions(_Out_ void **out)',
  SetSessionGraphOptimizationLevel: 'void *__stdcall Ort_SetSessionGraphOptimizationLevel(void *options, int level)',
  SetIntraOpNumThreads: 'void *__stdcall Ort_SetIntraOpNumThreads(void *options, int threads)',
  SetInterOpNumThreads: 'void *__stdcall Ort_SetInterOpNumThreads(void *options, int threads)',
  SetSessionExecutionMode: 'void *__stdcall Ort_SetSessionExecutionMode(void *options, int mode)',
  DisableMemPattern: 'void *__stdcall Ort_DisableMemPattern(void *options)',
  SessionOptionsAppendExecutionProvider: 'void *__stdcall Ort_SessionOptionsAppendExecutionProvider(void *options, const char *name, const char **keys, const char **values, size_t count)',
  SessionGetInputCount: 'void *__stdcall Ort_SessionGetInputCount(void *session, _Out_ size_t *out)',
  SessionGetOutputCount: 'void *__stdcall Ort_SessionGetOutputCount(void *session, _Out_ size_t *out)',
  SessionGetInputName: 'void *__stdcall Ort_SessionGetInputName(void *session, size_t index, void *allocator, _Out_ void **out)',
  SessionGetOutputName: 'void *__stdcall Ort_SessionGetOutputName(void *session, size_t index, void *allocator, _Out_ void **out)',
  CreateTensorWithDataAsOrtValue: 'void *__stdcall Ort_CreateTensorWithDataAsOrtValue(void *info, void *data, size_t bytes, const int64_t *shape, size_t shapeLen, int type, _Out_ void **out)',
  GetTensorMutableData: 'void *__stdcall Ort_GetTensorMutableData(void *value, _Out_ void **out)',
  GetTensorElementType: 'void *__stdcall Ort_GetTensorElementType(void *info, _Out_ int *out)',
  GetDimensionsCount: 'void *__stdcall Ort_GetDimensionsCount(void *info, _Out_ size_t *out)',
  GetDimensions: 'void *__stdcall Ort_GetDimensions(void *info, _Out_ int64_t *dims, size_t length)',
  GetTensorTypeAndShape: 'void *__stdcall Ort_GetTensorTypeAndShape(void *value, _Out_ void **out)',
  CreateCpuMemoryInfo: 'void *__stdcall Ort_CreateCpuMemoryInfo(int allocatorType, int memType, _Out_ void **out)',
  AllocatorFree: 'void *__stdcall Ort_AllocatorFree(void *allocator, void *p)',
  GetAllocatorWithDefaultOptions: 'void *__stdcall Ort_GetAllocatorWithDefaultOptions(_Out_ void **out)',
  ReleaseEnv: 'void __stdcall Ort_ReleaseEnv(void *p)',
  ReleaseStatus: 'void __stdcall Ort_ReleaseStatus(void *p)',
  ReleaseMemoryInfo: 'void __stdcall Ort_ReleaseMemoryInfo(void *p)',
  ReleaseSession: 'void __stdcall Ort_ReleaseSession(void *p)',
  ReleaseValue: 'void __stdcall Ort_ReleaseValue(void *p)',
  ReleaseTensorTypeAndShapeInfo: 'void __stdcall Ort_ReleaseTensorTypeAndShapeInfo(void *p)',
  ReleaseSessionOptions: 'void __stdcall Ort_ReleaseSessionOptions(void *p)',
} as const satisfies Partial<Record<Method, string>>;

type Used = keyof typeof PROTOS;
// 返回 OrtStatus * 的那些
type Checked = { [K in Used]: (typeof PROTOS)[K] extends `void *__stdcall ${string}` ? K : never }[Used];

// 一个 float32 张量：data 按行优先排，长度是 dims 各项的乘积
export interface Tensor {
  data: Float32Array;
  dims: readonly number[];
}

// 一个加载好的模型(一个输入、一个输出)
export interface Net {
  run(input: Tensor): Tensor;   // 返回的 data 在本模型下一次 run 之前有效：各次 run 共用一块缓冲区
  close(): void;
}

export interface Runtime {
  version: string;                                          // 运行库自己报的版本号
  open(file: string, threads: number, gpu: boolean): Net;   // threads：处理器执行单个算子的线程数；gpu：在显卡上运行，不可用时抛出
  close(): void;
}

type Pointer = unknown;   // koffi 给的原生指针；空指针是 null
type Call = (...args: unknown[]) => unknown;

// 按声明字符串定义的函数原型；同名的在进程里已经有时取已有的
function proto(koffi: Koffi, decl: string): TypeObject {
  const name = /(\w+)\s*\(/.exec(decl)?.[1];
  if (name === undefined) throw new Error(`bad prototype: ${decl}`);
  try {
    return koffi.type(name);
  } catch {
    return koffi.proto(decl);
  }
}

// 库句柄被回收时 koffi 会卸载 DLL，因此按路径常驻保留
const libs = new Map<string, LibraryHandle>();
function loadLib(koffi: Koffi, file: string): LibraryHandle {
  let lib = libs.get(file);
  if (!lib) libs.set(file, lib = koffi.load(file));
  return lib;
}

// 各项的乘积
export const sizeOf = (dims: readonly number[]): number => dims.reduce((n, d) => n * d, 1);

export function loadRuntime(koffi: Koffi, dll: string): Runtime {
  const at = (table: Pointer, index: number, decl: string): Call => {
    const pointer = koffi.decode(table, index * PTR_SIZE, 'void *') as Pointer;
    const type = proto(koffi, decl);
    return (...args) => koffi.call(pointer, type, ...args) as unknown;
  };
  const memcpy = loadLib(koffi, CRT_DLL).func(MEMCPY_PROTO) as (dst: Float32Array, src: Pointer, size: number) => Pointer;
  const base = loadLib(koffi, dll).func(ENTRY_PROTO)() as Pointer;
  const inBase = (name: (typeof BASE_METHODS)[number]): Call => at(base, BASE_METHODS.indexOf(name), BASE_PROTOS[name]);
  const version = String(inBase('GetVersionString')());
  const api = inBase('GetApi')(ORT_API_VERSION) as Pointer;
  if (api === null) throw new Error(`onnxruntime.dll is ${version}, API ${ORT_API_VERSION} is needed`);

  const bound = new Map<Used, Call>();
  const fn = (name: Used): Call => {
    let call = bound.get(name);
    if (!call) bound.set(name, call = at(api, ORT_API_METHODS.indexOf(name), PROTOS[name]));
    return call;
  };
  // 调一个返回 OrtStatus * 的函数：非空指针时读取错误信息和代码并释放该状态，随后抛出异常
  const ok = (name: Checked, ...args: unknown[]): void => {
    const status = fn(name)(...args) as Pointer;
    if (status === null) return;
    const text = String(fn('GetErrorMessage')(status));
    const code = Number(fn('GetErrorCode')(status));
    fn('ReleaseStatus')(status);
    throw new Error(`onnxruntime ${name}: ${text} (${code})`);
  };
  // 调一个最后一个参数是输出的函数，返回那个输出
  const out = <T = Pointer>(name: Checked, ...args: unknown[]): T => {
    const box: unknown[] = [null];
    ok(name, ...args, box);
    return box[0] as T;
  };

  const env = out('CreateEnv', ORT_LOGGING_LEVEL_ERROR, 'foxpanel');
  const memory = out('CreateCpuMemoryInfo', OrtArenaAllocator, OrtMemTypeDefault);
  const allocator = out('GetAllocatorWithDefaultOptions');

  // 会话的第 index 个输入或输出的名字
  const nameOf = (which: 'SessionGetInputName' | 'SessionGetOutputName', session: Pointer, index: number): string => {
    const text = out(which, session, index, allocator);
    try {
      return String(koffi.decode(text, 'char', -1));
    } finally {
      ok('AllocatorFree', allocator, text);
    }
  };

  // 一个输出张量的内容，用 memcpy 复制进 buffer(容量不足时换一块够大的)，返回 buffer 中的那一段。
  // Electron 里不许用原生内存做缓冲区，因此复制到普通内存
  const read = (value: Pointer, buffer: Float32Array): Tensor => {
    const info = out('GetTensorTypeAndShape', value);
    try {
      const type = out<number>('GetTensorElementType', info);
      if (type !== ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT) throw new Error(`onnxruntime: the output element type is ${type}, float32 is needed`);
      const rank = Number(out<number | bigint>('GetDimensionsCount', info));
      const raw = new Array<number | bigint>(rank).fill(0);
      ok('GetDimensions', info, raw, rank);
      const dims = raw.map(Number);
      const count = sizeOf(dims);
      const data = count > buffer.length ? new Float32Array(count) : buffer.subarray(0, count);
      if (count) memcpy(data, out('GetTensorMutableData', value), data.byteLength);
      return { dims, data };
    } finally {
      fn('ReleaseTensorTypeAndShapeInfo')(info);
    }
  };

  return {
    version,
    open(file, threads, gpu) {
      const options = out('CreateSessionOptions');
      let session: Pointer;
      try {
        ok('SetIntraOpNumThreads', options, threads);
        ok('SetInterOpNumThreads', options, 1);
        ok('SetSessionGraphOptimizationLevel', options, ORT_ENABLE_ALL);
        // DirectML 要求算子依次执行、不用内存规划
        if (gpu) {
          loadLib(koffi, directmlDll(dll));
          ok('SetSessionExecutionMode', options, ORT_SEQUENTIAL);
          ok('DisableMemPattern', options);
          const keys = Object.keys(DIRECTML_OPTIONS);
          ok('SessionOptionsAppendExecutionProvider', options, DIRECTML, keys, Object.values(DIRECTML_OPTIONS), keys.length);
        }
        session = out('CreateSession', env, file, options);
      } finally {
        fn('ReleaseSessionOptions')(options);
      }
      let inputName: string;
      let outputName: string;
      try {
        const inputs = Number(out<number | bigint>('SessionGetInputCount', session));
        const outputs = Number(out<number | bigint>('SessionGetOutputCount', session));
        if (inputs !== 1 || outputs !== 1) throw new Error(`onnxruntime: ${file} has ${inputs} inputs and ${outputs} outputs, one of each is needed`);
        inputName = nameOf('SessionGetInputName', session, 0);
        outputName = nameOf('SessionGetOutputName', session, 0);
      } catch (e) {
        fn('ReleaseSession')(session);
        throw e;
      }
      let open = true;
      let buffer: Float32Array = new Float32Array(0);   // 输出张量复制到的缓冲区，按用过的最大输出保留
      return {
        run(input) {
          if (!open) throw new Error('onnxruntime: the model is closed');
          if (input.data.length !== sizeOf(input.dims)) throw new Error(`onnxruntime: ${input.data.length} values do not fill [${input.dims.join(', ')}]`);
          // 输入张量直接用 input.data 的内存；它在 Run 返回之前一直被这里引用着
          const value = out('CreateTensorWithDataAsOrtValue', memory, input.data, input.data.byteLength, [...input.dims], input.dims.length, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT);
          try {
            const results: unknown[] = [null];
            ok('Run', session, null, [inputName], [value], 1, [outputName], 1, results);
            try {
              const output = read(results[0], buffer);
              if (output.data.length > buffer.length) buffer = output.data;
              return output;
            } finally {
              fn('ReleaseValue')(results[0]);
            }
          } finally {
            fn('ReleaseValue')(value);
          }
        },
        close() {
          if (!open) return;
          open = false;
          fn('ReleaseSession')(session);
        },
      };
    },
    close() {
      fn('ReleaseMemoryInfo')(memory);
      fn('ReleaseEnv')(env);
    },
  };
}
