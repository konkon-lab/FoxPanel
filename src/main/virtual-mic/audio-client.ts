// 向一个播放端点写入声音(WASAPI 共享模式，经 koffi 调用 COM)：48 kHz 单声道 16 位 PCM，由系统的混音器转换为端点自身的格式。
// 流打开后端点被停用、拔出或格式变更时，各调用以带 HRESULT 的错误抛出，由调用方关闭该流。

import { check, Com, guid, IUNKNOWN_METHODS, releaseCom } from '../../xr/native/com.ts';
import { loadLib } from '../../xr/native/ffi.ts';
import { CONSTANTS as MM, type Device, numberCall, objectCall } from './endpoints.ts';
import { BITS, CHANNELS, SAMPLE_BYTES, SAMPLE_RATE } from './layout.ts';

// Windows SDK 头文件里的常量(测试比对)
export const CONSTANTS = {
  AUDCLNT_SHAREMODE_SHARED: 0,                           // 共享模式：与其他程序共用该端点
  AUDCLNT_STREAMFLAGS_NOPERSIST: 0x00080000,             // 该流的音量和静音不保留到下次
  AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY: 0x08000000,   // 转换采样率时使用默认质量
  AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM: 0x80000000,        // 所给格式与端点的混音格式不同时由系统转换
  WAVE_FORMAT_PCM: 1,                                    // WAVEFORMATEX 的格式标记：整数 PCM
} as const;

// 用到的接口 ID(测试和 Windows SDK 头文件比对)
export const IDS = {
  IAudioClient: '1cb9ad4c-dbfa-4c32-b178-c2f568a703b2',
  IAudioRenderClient: 'f294acfc-3146-4483-a7bf-addca7c260e2',
} as const;

// 用到的 COM 接口的虚表，方法按 Windows SDK 头文件里的顺序(测试比对)
export const METHODS = {
  IAudioClient: [...IUNKNOWN_METHODS, 'Initialize', 'GetBufferSize', 'GetStreamLatency', 'GetCurrentPadding', 'IsFormatSupported',
    'GetMixFormat', 'GetDevicePeriod', 'Start', 'Stop', 'Reset', 'SetEventHandle', 'GetService'],
  IAudioRenderClient: [...IUNKNOWN_METHODS, 'GetBuffer', 'ReleaseBuffer'],
} as const;

export const WAVEFORMATEX_BYTES = 18;       // WAVEFORMATEX 的字节数(按 1 字节对齐)
export const BUFFER_MS = 200;               // 向系统请求的缓冲时长(毫秒)
const HNS_PER_MS = 10_000;                  // REFERENCE_TIME 的单位为 100 纳秒：一毫秒所含的单位数

const IID_CLIENT = guid(IDS.IAudioClient);
const IID_RENDER = guid(IDS.IAudioRenderClient);

// 各方法的原型(原型名在整个进程中共用，所取名字不与别处重复)
const ACTIVATE = 'int __stdcall WasapiDeviceActivate(void *self, const GUID *iid, uint32 context, void *params, _Out_ void **object)';
const INITIALIZE = 'int __stdcall WasapiClientInitialize(void *self, int mode, uint32 flags, int64 duration, int64 period, const void *format, const GUID *session)';
const GET_BUFFER_SIZE = 'int __stdcall WasapiClientGetBufferSize(void *self, _Out_ uint32 *frames)';
const GET_PADDING = 'int __stdcall WasapiClientGetCurrentPadding(void *self, _Out_ uint32 *frames)';
const GET_MIX_FORMAT = 'int __stdcall WasapiClientGetMixFormat(void *self, _Out_ void **format)';
const plain = (name: string): string => `int __stdcall WasapiClient${name}(void *self)`;   // 无其他参数的方法
const GET_SERVICE = 'int __stdcall WasapiClientGetService(void *self, const GUID *iid, _Out_ void **object)';
const GET_BUFFER = 'int __stdcall WasapiRenderGetBuffer(void *self, uint32 frames, _Out_ void **data)';
const RELEASE_BUFFER = 'int __stdcall WasapiRenderReleaseBuffer(void *self, uint32 frames, uint32 flags)';

type Client = Com<typeof METHODS.IAudioClient[number]>;
type Render = Com<typeof METHODS.IAudioRenderClient[number]>;
type NativeCall = (...args: unknown[]) => unknown;

// 一种声音格式
export interface WaveFormat {
  tag: number;        // 格式标记(WAVE_FORMAT_PCM、WAVE_FORMAT_EXTENSIBLE 等)
  channels: number;
  rate: number;       // 采样率(Hz)
  bits: number;       // 每个采样的位数
}

// 将格式写为 WAVEFORMATEX 的字节(整数 PCM)
export function waveFormatBytes(channels: number, rate: number, bits: number): Buffer {
  const b = Buffer.alloc(WAVEFORMATEX_BYTES);
  const block = channels * (bits / 8);
  b.writeUInt16LE(CONSTANTS.WAVE_FORMAT_PCM, 0);
  b.writeUInt16LE(channels, 2);
  b.writeUInt32LE(rate, 4);
  b.writeUInt32LE(rate * block, 8);
  b.writeUInt16LE(block, 12);
  b.writeUInt16LE(bits, 14);
  b.writeUInt16LE(0, 16);
  return b;
}

// WAVEFORMATEX 的字节 → 格式
export function readWaveFormat(b: Buffer): WaveFormat {
  return { tag: b.readUInt16LE(0), channels: b.readUInt16LE(2), rate: b.readUInt32LE(4), bits: b.readUInt16LE(14) };
}

// 内存之间的复制、释放系统分配的内存
interface Memory {
  move: NativeCall;   // RtlMoveMemory
  free: NativeCall;   // CoTaskMemFree
}
let memory: Memory | null = null;
function native(): Memory {
  memory ??= {
    move: loadLib('kernel32.dll').func('void __stdcall RtlMoveMemory(void *destination, const void *source, size_t length)') as NativeCall,
    free: loadLib('ole32.dll').func('void __stdcall CoTaskMemFree(void *block)') as NativeCall,
  };
  return memory;
}

// 端点的音频客户端；使用后由调用方释放
function activate(device: Device): unknown {
  return objectCall(device, 'Activate', ACTIVATE, IID_CLIENT, MM.CLSCTX_ALL, null);
}

// 端点的混音格式(系统混音器用的格式)；调用失败时抛出
export function mixFormat(device: Device): WaveFormat {
  const ptr = activate(device);
  try {
    const client: Client = new Com(ptr, METHODS.IAudioClient);
    const format = objectCall(client, 'GetMixFormat', GET_MIX_FORMAT);
    try {
      const copy = Buffer.alloc(WAVEFORMATEX_BYTES);
      native().move(copy, format, WAVEFORMATEX_BYTES);
      return readWaveFormat(copy);
    } finally {
      native().free(format);
    }
  } finally {
    releaseCom(ptr);
  }
}

// 一条向播放端点写入声音的流。各方法在端点失效时抛出
export interface RenderStream {
  readonly frames: number;               // 系统分配给该流的缓冲可容纳的采样数
  padding(): number;                     // 已写入、系统尚未取走的采样数
  write(samples: Int16Array): void;      // 写入这些采样；个数不得超过 frames - padding()
  start(): void;
  stop(): void;
  reset(): void;                         // 丢弃已写入、尚未取走的采样；调用前须 stop
  close(): void;                         // 释放该流，此后不可再用
}

// 在端点上打开一条流：共享模式，48 kHz 单声道 16 位，缓冲 BUFFER_MS。无法打开时抛出(附带所在步骤和 HRESULT)
export function openRender(device: Device): RenderStream {
  const clientPtr = activate(device);
  let renderPtr: unknown = null;
  try {
    const client: Client = new Com(clientPtr, METHODS.IAudioClient);
    const flags = (CONSTANTS.AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | CONSTANTS.AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY | CONSTANTS.AUDCLNT_STREAMFLAGS_NOPERSIST) >>> 0;
    check(client.call('Initialize', INITIALIZE, CONSTANTS.AUDCLNT_SHAREMODE_SHARED, flags, BUFFER_MS * HNS_PER_MS, 0,
      waveFormatBytes(CHANNELS, SAMPLE_RATE, BITS), null), 'IAudioClient.Initialize');
    const frames = numberCall(client, 'GetBufferSize', GET_BUFFER_SIZE);
    renderPtr = objectCall(client, 'GetService', GET_SERVICE, IID_RENDER);
    const render: Render = new Com(renderPtr, METHODS.IAudioRenderClient);
    const owned = renderPtr;
    return {
      frames,
      padding: () => numberCall(client, 'GetCurrentPadding', GET_PADDING),
      write(samples) {
        if (samples.length === 0) return;
        const data = objectCall(render, 'GetBuffer', GET_BUFFER, samples.length);
        native().move(data, Buffer.from(samples.buffer, samples.byteOffset, samples.length * SAMPLE_BYTES), samples.length * SAMPLE_BYTES);
        check(render.call('ReleaseBuffer', RELEASE_BUFFER, samples.length, 0), 'IAudioRenderClient.ReleaseBuffer');
      },
      start: () => check(client.call('Start', plain('Start')), 'IAudioClient.Start'),
      stop: () => check(client.call('Stop', plain('Stop')), 'IAudioClient.Stop'),
      reset: () => check(client.call('Reset', plain('Reset')), 'IAudioClient.Reset'),
      close() {
        releaseCom(owned);
        releaseCom(clientPtr);
      },
    };
  } catch (e) {
    releaseCom(renderPtr);
    releaseCom(clientPtr);
    throw e;
  }
}
