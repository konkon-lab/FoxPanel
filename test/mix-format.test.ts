// 端点的混音格式(dev/mix-format.ts)：WAVEFORMATEX 的读取；经假的 IMMDevice、IAudioClient(wasapi-rig.ts)读取混音格式。不接触本机的音频设备。

import test from 'node:test';
import assert from 'node:assert/strict';
import koffi from 'koffi';
import { mixFormat, readWaveFormat } from '../dev/mix-format.ts';
import { loadLib } from '../src/native/ffi.ts';
import { CONSTANTS, IDS, waveFormatBytes } from '../src/main/virtual-mic/audio-client.ts';
import { CONSTANTS as MM } from '../src/main/virtual-mic/endpoints.ts';
import { AUDCLNT_E_DEVICE_INVALIDATED, rig } from './wasapi-rig.ts';

const WAVE_FORMAT_EXTENSIBLE = 0xfffe;   // WAVEFORMATEX 的格式标记：后面跟着 WAVEFORMATEXTENSIBLE 的各字段
const EXTENSIBLE_EXTRA = 22;             // WAVEFORMATEXTENSIBLE 比 WAVEFORMATEX 多的字节数(cbSize 的值)
const ACTIVATE_CALL = ['Device.Activate', IDS.IAudioClient, MM.CLSCTX_ALL, null];

test('WAVEFORMATEX：写出的字节读回来是同一种格式', () => {
  for (const [channels, rate, bits] of [[1, 48000, 16], [2, 44100, 24], [6, 96000, 32], [8, 192000, 8]] as const) {
    assert.deepEqual(readWaveFormat(waveFormatBytes(channels, rate, bits)), { tag: CONSTANTS.WAVE_FORMAT_PCM, channels, rate, bits });
  }
});

// WAVE_FORMAT_EXTENSIBLE 的格式开头的 18 个字节(后面的字段不在里面)
function extensibleHead(channels: number, rate: number, bits: number): Buffer {
  const b = waveFormatBytes(channels, rate, bits);
  b.writeUInt16LE(WAVE_FORMAT_EXTENSIBLE, 0);
  b.writeUInt16LE(EXTENSIBLE_EXTRA, 16);
  return b;
}

test('WAVEFORMATEX：WAVE_FORMAT_EXTENSIBLE 的格式读出标记 0xFFFE 和声道数、采样率、位数', () => {
  assert.deepEqual(readWaveFormat(extensibleHead(2, 48000, 32)), { tag: 0xfffe, channels: 2, rate: 48000, bits: 32 });
});

// COM 的分配器分出的一块内存，里面是 bytes(mixFormat 读完用 CoTaskMemFree 放掉它)
function taskMemory(bytes: Buffer): bigint {
  const alloc = loadLib('ole32.dll').func('void *__stdcall CoTaskMemAlloc(size_t bytes)') as (bytes: number) => unknown;
  const ptr = alloc(bytes.length);
  assert.equal(typeof ptr, 'bigint');
  koffi.encode(ptr, koffi.array('uint8', bytes.length), [...bytes]);
  return ptr as bigint;
}

test('混音格式：Activate 要 IAudioClient，读出 GetMixFormat 交出的格式，IAudioClient 放掉一次', () => {
  // 系统的混音格式通常是 WAVE_FORMAT_EXTENSIBLE：开头 18 个字节之后还有 22 个字节
  const extensible = Buffer.concat([extensibleHead(2, 48000, 32), Buffer.alloc(EXTENSIBLE_EXTRA, 0xee)]);
  const fake = rig({ mix: taskMemory(extensible) });
  try {
    assert.deepEqual(mixFormat(fake.device), { tag: 0xfffe, channels: 2, rate: 48000, bits: 32 });
    assert.deepEqual(fake.calls, [ACTIVATE_CALL, ['Client.GetMixFormat'], ['Client.Release']]);
  } finally {
    fake.close();
  }
  const pcm = rig({ mix: taskMemory(waveFormatBytes(1, 44100, 16)) });
  try {
    assert.deepEqual(mixFormat(pcm.device), { tag: 1, channels: 1, rate: 44100, bits: 16 });
  } finally {
    pcm.close();
  }
});

test('混音格式：GetMixFormat 失败时抛出带 HRESULT 的错误，IAudioClient 放掉一次；Activate 失败时别的都不调', () => {
  const format = rig({ fail: { 'Client.GetMixFormat': AUDCLNT_E_DEVICE_INVALIDATED } });
  try {
    assert.throws(() => mixFormat(format.device), /^Error: GetMixFormat 失败 0x88890004$/);
    assert.deepEqual(format.calls, [ACTIVATE_CALL, ['Client.GetMixFormat'], ['Client.Release']]);
  } finally {
    format.close();
  }
  const activate = rig({ fail: { 'Device.Activate': AUDCLNT_E_DEVICE_INVALIDATED } });
  try {
    assert.throws(() => mixFormat(activate.device), /^Error: Activate 失败 0x88890004$/);
    assert.deepEqual(activate.calls, [ACTIVATE_CALL]);
  } finally {
    activate.close();
  }
});
