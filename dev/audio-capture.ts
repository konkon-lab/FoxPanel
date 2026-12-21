// 开发用：从指定的录音端点录音(WASAPI 共享模式，48 kHz 单声道 16 位)，供端到端检查使用。

import { check, Com, guid, IUNKNOWN_METHODS, releaseCom } from '../src/xr/native/com.ts';
import { loadLib } from '../src/xr/native/ffi.ts';
import { CONSTANTS as AUDIO, IDS, METHODS, waveFormatBytes } from '../src/main/virtual-mic/audio-client.ts';
import { CONSTANTS as MM, type Device, numberCall, objectCall } from '../src/main/virtual-mic/endpoints.ts';
import { BITS, CHANNELS, SAMPLE_BYTES, SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';

const IID_CLIENT = guid(IDS.IAudioClient);
const IID_CAPTURE = guid('c8adbd64-e71e-48a0-a4de-185c395cd317');   // IAudioCaptureClient
const CAPTURE_METHODS = [...IUNKNOWN_METHODS, 'GetBuffer', 'ReleaseBuffer', 'GetNextPacketSize'] as const;
const BUFFER_HNS = 10_000_000;   // 缓冲 1 秒(单位 100 纳秒)

const ACTIVATE = 'int __stdcall ProbeDeviceActivate(void *self, const GUID *iid, uint32 context, void *params, _Out_ void **object)';
const INITIALIZE = 'int __stdcall ProbeClientInitialize(void *self, int mode, uint32 flags, int64 duration, int64 period, const void *format, const GUID *session)';
const START = 'int __stdcall ProbeClientStart(void *self)';
const STOP = 'int __stdcall ProbeClientStop(void *self)';
const GET_SERVICE = 'int __stdcall ProbeClientGetService(void *self, const GUID *iid, _Out_ void **object)';
const NEXT_SIZE = 'int __stdcall ProbeCaptureGetNextPacketSize(void *self, _Out_ uint32 *frames)';
const GET_BUFFER = 'int __stdcall ProbeCaptureGetBuffer(void *self, _Out_ void **data, _Out_ uint32 *frames, _Out_ uint32 *flags, void *position, void *time)';
const RELEASE_BUFFER = 'int __stdcall ProbeCaptureReleaseBuffer(void *self, uint32 frames)';

const move = loadLib('kernel32.dll').func('void __stdcall RtlMoveMemory(void *destination, const void *source, size_t length)') as (...args: unknown[]) => unknown;

// 一条录音流
export interface CaptureStream {
  read(): Int16Array;   // 取出系统已录得的采样；无采样时返回空数组
  close(): void;
}

// 在端点上开始录音；无法开启时抛出异常
export function openCapture(device: Device): CaptureStream {
  const clientPtr = objectCall(device, 'Activate', ACTIVATE, IID_CLIENT, MM.CLSCTX_ALL, null);
  const client = new Com(clientPtr, METHODS.IAudioClient);
  const flags = (AUDIO.AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDIO.AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY | AUDIO.AUDCLNT_STREAMFLAGS_NOPERSIST) >>> 0;
  check(client.call('Initialize', INITIALIZE, AUDIO.AUDCLNT_SHAREMODE_SHARED, flags, BUFFER_HNS, 0, waveFormatBytes(CHANNELS, SAMPLE_RATE, BITS), null), 'Initialize');
  const capturePtr = objectCall(client, 'GetService', GET_SERVICE, IID_CAPTURE);
  const capture = new Com(capturePtr, CAPTURE_METHODS);
  check(client.call('Start', START), 'Start');
  return {
    read() {
      const parts: Int16Array[] = [];
      while (numberCall(capture, 'GetNextPacketSize', NEXT_SIZE) > 0) {
        const data: unknown[] = [null];
        const frames: unknown[] = [0];
        const state: unknown[] = [0];
        check(capture.call('GetBuffer', GET_BUFFER, data, frames, state, null, null), 'GetBuffer');
        const count = Number(frames[0]);
        const copy = Buffer.alloc(count * SAMPLE_BYTES);
        if (count > 0) move(copy, data[0], copy.length);
        check(capture.call('ReleaseBuffer', RELEASE_BUFFER, count), 'ReleaseBuffer');
        parts.push(new Int16Array(copy.buffer, copy.byteOffset, count));
      }
      const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        all.set(p, at);
        at += p.length;
      }
      return all;
    },
    close() {
      client.call('Stop', STOP);
      releaseCom(capturePtr);
      releaseCom(clientPtr);
    },
  };
}
