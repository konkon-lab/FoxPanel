// 开发用：读取端点的混音格式(系统混音器使用的格式)，供探针 cable-probe.ts 使用。

import { Com, guid, releaseCom } from '../src/native/com.ts';
import { loadLib } from '../src/native/ffi.ts';
import { IDS, METHODS, WAVEFORMATEX_BYTES } from '../src/main/virtual-mic/audio-client.ts';
import { CONSTANTS as MM, type Device, objectCall } from '../src/main/virtual-mic/endpoints.ts';

// 一种声音格式
export interface WaveFormat {
  tag: number;        // 格式标记(WAVE_FORMAT_PCM、WAVE_FORMAT_EXTENSIBLE 等)
  channels: number;
  rate: number;       // 采样率(Hz)
  bits: number;       // 每个采样的位数
}

const ACTIVATE = 'int __stdcall ProbeMixDeviceActivate(void *self, const GUID *iid, uint32 context, void *params, _Out_ void **object)';
const GET_MIX_FORMAT = 'int __stdcall ProbeClientGetMixFormat(void *self, _Out_ void **format)';

type NativeCall = (...args: unknown[]) => unknown;

// WAVEFORMATEX 的字节 → 格式
export function readWaveFormat(b: Buffer): WaveFormat {
  return { tag: b.readUInt16LE(0), channels: b.readUInt16LE(2), rate: b.readUInt32LE(4), bits: b.readUInt16LE(14) };
}

// 端点的混音格式；调用失败时抛出
export function mixFormat(device: Device): WaveFormat {
  const move = loadLib('kernel32.dll').func('void __stdcall RtlMoveMemory(void *destination, const void *source, size_t length)') as NativeCall;
  const free = loadLib('ole32.dll').func('void __stdcall CoTaskMemFree(void *block)') as NativeCall;
  const ptr = objectCall(device, 'Activate', ACTIVATE, guid(IDS.IAudioClient), MM.CLSCTX_ALL, null);
  try {
    const format = objectCall(new Com(ptr, METHODS.IAudioClient), 'GetMixFormat', GET_MIX_FORMAT);
    try {
      const copy = Buffer.alloc(WAVEFORMATEX_BYTES);
      move(copy, format, WAVEFORMATEX_BYTES);
      return readWaveFormat(copy);
    } finally {
      free(format);
    }
  } finally {
    releaseCom(ptr);
  }
}
