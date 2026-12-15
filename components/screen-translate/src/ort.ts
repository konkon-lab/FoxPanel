// ONNX Runtime 的 C 接口：用到的函数的原型和枚举值。
// 函数表里函数的顺序在 ort-api.ts(由头文件生成)；下面手写的原型由 test/ort-abi.test.ts 对头文件核对。

import type { ORT_API_METHODS } from './ort-api.ts';

type Method = (typeof ORT_API_METHODS)[number];

// 头文件里的枚举值
export const ORT_LOGGING_LEVEL_ERROR = 3;                   // OrtLoggingLevel：只记错误和更重的(运行库的日志写到标准错误)
export const ORT_ENABLE_ALL = 99;                           // GraphOptimizationLevel：图优化全开
export const ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT = 1;       // ONNXTensorElementDataType：float32
export const OrtArenaAllocator = 1;                         // OrtAllocatorType
export const OrtMemTypeDefault = 0;                         // OrtMemType

// dll 导出的入口函数
export const ENTRY_PROTO = 'void *__stdcall OrtGetApiBase()';
// OrtApiBase 里的函数名，按声明顺序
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
