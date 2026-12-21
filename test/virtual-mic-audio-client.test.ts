// 往播放端点写声音的流(src/main/virtual-mic/audio-client.ts)：WAVEFORMATEX 的写和读；
// 用到的 COM 接口的方法顺序、ID、常量和 WAVEFORMATEX 的布局和 Windows SDK 头文件比对(装着 SDK 时)；
// 开流、写采样、开始和停止、放掉、读混音格式对着测试用回调搭的假 IMMDevice、IAudioClient、IAudioRenderClient。不碰本机的音频设备。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import koffi, { type TypeObject } from 'koffi';
import { Com, IUNKNOWN_METHODS } from '../src/xr/native/com.ts';
import { loadLib, PTR_SIZE } from '../src/xr/native/ffi.ts';
import { CONSTANTS as MM, METHODS as MM_METHODS, type Device } from '../src/main/virtual-mic/endpoints.ts';
import {
  BUFFER_MS, CONSTANTS, IDS, METHODS, mixFormat, openRender, readWaveFormat, waveFormatBytes, WAVEFORMATEX_BYTES,
} from '../src/main/virtual-mic/audio-client.ts';

const KITS = 'C:/Program Files (x86)/Windows Kits/10/Include';   // Windows SDK 头文件的位置
const NO_SDK = '这台机器没装 Windows SDK';
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;   // WAVEFORMATEX 的格式标记：后面跟着 WAVEFORMATEXTENSIBLE 的各字段
const EXTENSIBLE_EXTRA = 22;             // WAVEFORMATEXTENSIBLE 比 WAVEFORMATEX 多的字节数(cbSize 的值)

// 装着的 Windows SDK 里的一个头文件：从新到旧找各版本，取第一个有这个文件的；都没有时为 null
function sdkHeader(file: string): string | null {
  const versions = fs.existsSync(KITS) ? fs.readdirSync(KITS).filter(d => /^10\./.test(d)).sort().reverse() : [];
  const full = versions.map(version => path.join(KITS, version, file)).find(f => fs.existsSync(f));
  return full === undefined ? null : fs.readFileSync(full, 'utf8');
}

// 头文件里写的数(十进制或 0x 开头，可带 L、U 后缀)；没找到时是 NaN
const num = (text: string | undefined): number => Number((text ?? 'NaN').replace(/[uUlL]+$/, ''));

// ---------- WAVEFORMATEX ----------

test('WAVEFORMATEX：48 kHz 单声道 16 位写成的 18 个字节', () => {
  assert.equal(WAVEFORMATEX_BYTES, 18);
  assert.deepEqual([...waveFormatBytes(1, 48000, 16)], [
    0x01, 0x00,               // wFormatTag：WAVE_FORMAT_PCM
    0x01, 0x00,               // nChannels：1
    0x80, 0xbb, 0x00, 0x00,   // nSamplesPerSec：48000
    0x00, 0x77, 0x01, 0x00,   // nAvgBytesPerSec：96000
    0x02, 0x00,               // nBlockAlign：2
    0x10, 0x00,               // wBitsPerSample：16
    0x00, 0x00,               // cbSize：0
  ]);
});

test('WAVEFORMATEX：每秒字节数和块大小跟着声道数、采样率、位数算', () => {
  const b = waveFormatBytes(2, 44100, 24);
  assert.equal(b.length, 18);
  assert.equal(b.readUInt32LE(8), 44100 * 6);
  assert.equal(b.readUInt16LE(12), 6);
  assert.equal(b.readUInt16LE(16), 0);
});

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

// ---------- 和 Windows SDK 头文件比对 ----------

test('虚表：用到的方法在各接口里的序号', () => {
  const at = (iface: keyof typeof METHODS, method: string): number => (METHODS[iface] as readonly string[]).indexOf(method);
  assert.deepEqual({
    initialize: at('IAudioClient', 'Initialize'), bufferSize: at('IAudioClient', 'GetBufferSize'), padding: at('IAudioClient', 'GetCurrentPadding'),
    mix: at('IAudioClient', 'GetMixFormat'), start: at('IAudioClient', 'Start'), stop: at('IAudioClient', 'Stop'), reset: at('IAudioClient', 'Reset'),
    service: at('IAudioClient', 'GetService'),
    getBuffer: at('IAudioRenderClient', 'GetBuffer'), releaseBuffer: at('IAudioRenderClient', 'ReleaseBuffer'),
  }, { initialize: 3, bufferSize: 4, padding: 6, mix: 8, start: 10, stop: 11, reset: 12, service: 14, getBuffer: 3, releaseBuffer: 4 });
  assert.equal(METHODS.IAudioClient.length, 15);
  assert.equal(METHODS.IAudioRenderClient.length, 5);
  // 每个接口开头都是 IUnknown 的三个方法
  for (const [iface, methods] of Object.entries(METHODS)) assert.deepEqual(methods.slice(0, IUNKNOWN_METHODS.length), [...IUNKNOWN_METHODS], iface);
});

test('虚表：各接口的方法顺序和 Windows SDK 头文件一样', t => {
  const text = sdkHeader('um/audioclient.h');
  if (text === null) {
    t.skip(NO_SDK);
    return;
  }
  for (const iface of Object.keys(METHODS)) {
    const body: string | undefined = new RegExp(`typedef struct ${iface}Vtbl\\s*\\{([\\s\\S]*?)\\}\\s*${iface}Vtbl;`).exec(text)?.[1];
    assert.ok(body, `audioclient.h 里没有 ${iface}Vtbl`);
    assert.deepEqual([...body.matchAll(/\(\s*STDMETHODCALLTYPE\s*\*(\w+)\s*\)/g)].map(m => m[1]), [...METHODS[iface as keyof typeof METHODS]], iface);
  }
});

test('ID：接口 ID 和 Windows SDK 头文件一样', t => {
  const text = sdkHeader('um/audioclient.h');
  if (text === null) {
    t.skip(NO_SDK);
    return;
  }
  const found: Record<string, string | undefined> = {};
  for (const iface of Object.keys(IDS)) found[iface] = new RegExp(`MIDL_INTERFACE\\("([\\w-]+)"\\)\\s*${iface}\\s*:`).exec(text)?.[1]?.toLowerCase();
  assert.deepEqual(found, IDS);
});

test('常量：每一项都和 Windows SDK 头文件一样', t => {
  const session = sdkHeader('um/audiosessiontypes.h');
  const client = sdkHeader('um/audioclient.h');
  const reg = sdkHeader('shared/mmreg.h');
  if (session === null || client === null || reg === null) {
    t.skip(NO_SDK);
    return;
  }
  const define = (text: string, name: string): number => num(new RegExp(`#define\\s+${name}\\s+(\\w+)`).exec(text)?.[1]);
  // AUDCLNT_SHAREMODE：没写数的枚举，SHARED 是第一项(0)，EXCLUSIVE 紧跟着
  const modes = /typedef enum _AUDCLNT_SHAREMODE\s*\{([^}]*)\}/.exec(session)?.[1]?.split(',').map(s => s.trim());
  assert.deepEqual(modes, ['AUDCLNT_SHAREMODE_SHARED', 'AUDCLNT_SHAREMODE_EXCLUSIVE']);
  // Initialize 的第一个参数是这个枚举
  assert.match(client, /\*Initialize\s*\)\(\s*IAudioClient\s*\*\s*This,\s*(\/\*[^/]*\*\/\s*)?(_In_\s+)?AUDCLNT_SHAREMODE\s+ShareMode,/);
  const header: Record<keyof typeof CONSTANTS, number> = {
    AUDCLNT_SHAREMODE_SHARED: (modes ?? []).indexOf('AUDCLNT_SHAREMODE_SHARED'),
    AUDCLNT_STREAMFLAGS_NOPERSIST: define(session, 'AUDCLNT_STREAMFLAGS_NOPERSIST'),
    AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY: define(session, 'AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY'),
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM: define(session, 'AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM'),
    WAVE_FORMAT_PCM: define(reg, 'WAVE_FORMAT_PCM'),
  };
  assert.deepEqual(header, CONSTANTS);
  assert.equal(define(reg, 'WAVE_FORMAT_EXTENSIBLE'), WAVE_FORMAT_EXTENSIBLE);
});

test('WAVEFORMATEX：字节数和各字段的偏移和 Windows SDK 头文件里按 1 字节对齐的结构一样', t => {
  const reg = sdkHeader('shared/mmreg.h');
  if (reg === null) {
    t.skip(NO_SDK);
    return;
  }
  const start = reg.indexOf('typedef struct tWAVEFORMATEX');
  const body = /\{([\s\S]*?)\}\s*WAVEFORMATEX\s*;/.exec(reg.slice(start))?.[1];
  assert.ok(start >= 0 && body, 'mmreg.h 里没有 WAVEFORMATEX');
  // 结构前面有 pshpack1.h、还没到 poppack.h：各字段一个挨一个
  const packs = [...reg.slice(0, start).matchAll(/#include\s+"(pshpack\d|poppack)\.h"/g)].map(m => m[1]);
  assert.deepEqual(packs, ['pshpack1']);
  const sizes: Readonly<Record<string, number>> = { WORD: 2, DWORD: 4 };
  const offsets: Record<string, number> = {};
  let bytes = 0;
  for (const m of body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(\w+)\s+(\w+)\s*;/g)) {
    const size = sizes[m[1] ?? ''];
    assert.ok(size, `不认识的字段类型 ${m[1]}`);
    offsets[m[2] ?? ''] = bytes;
    bytes += size;
  }
  const at = (name: string): number => offsets[name] ?? -1;
  assert.deepEqual({ ...offsets }, { wFormatTag: 0, nChannels: 2, nSamplesPerSec: 4, nAvgBytesPerSec: 8, nBlockAlign: 12, wBitsPerSample: 14, cbSize: 16 });
  assert.equal(bytes, WAVEFORMATEX_BYTES);

  // 写：各字段落在头文件算出的偏移上
  const written = waveFormatBytes(2, 44100, 24);
  assert.equal(written.length, bytes);
  assert.deepEqual({
    wFormatTag: written.readUInt16LE(at('wFormatTag')), nChannels: written.readUInt16LE(at('nChannels')),
    nSamplesPerSec: written.readUInt32LE(at('nSamplesPerSec')), nAvgBytesPerSec: written.readUInt32LE(at('nAvgBytesPerSec')),
    nBlockAlign: written.readUInt16LE(at('nBlockAlign')), wBitsPerSample: written.readUInt16LE(at('wBitsPerSample')),
    cbSize: written.readUInt16LE(at('cbSize')),
  }, { wFormatTag: 1, nChannels: 2, nSamplesPerSec: 44100, nAvgBytesPerSec: 264600, nBlockAlign: 6, wBitsPerSample: 24, cbSize: 0 });

  // 读：从头文件算出的偏移上取
  const raw = Buffer.alloc(bytes);
  raw.writeUInt16LE(WAVE_FORMAT_EXTENSIBLE, at('wFormatTag'));
  raw.writeUInt16LE(6, at('nChannels'));
  raw.writeUInt32LE(96000, at('nSamplesPerSec'));
  raw.writeUInt32LE(0x11223344, at('nAvgBytesPerSec'));
  raw.writeUInt16LE(0x5566, at('nBlockAlign'));
  raw.writeUInt16LE(32, at('wBitsPerSample'));
  raw.writeUInt16LE(EXTENSIBLE_EXTRA, at('cbSize'));
  assert.deepEqual(readWaveFormat(raw), { tag: WAVE_FORMAT_EXTENSIBLE, channels: 6, rate: 96000, bits: 32 });
});

// ---------- 假的 IMMDevice、IAudioClient、IAudioRenderClient ----------

const WINDOWS = process.platform === 'win32';
const RELEASE_SLOT = 2;   // IUnknown 的 Release 在虚表里的序号
// 各接口虚表的项数和用到的方法的序号，照 Windows SDK 写死(不取 METHODS：METHODS 由上面的测试和头文件比对)
const DEVICE_SLOTS = 7;
const ACTIVATE_SLOT = 3;
const CLIENT_SLOTS = 15;
const CLIENT = { Initialize: 3, GetBufferSize: 4, GetCurrentPadding: 6, GetMixFormat: 8, Start: 10, Stop: 11, Reset: 12, GetService: 14 } as const;
const RENDER_SLOTS = 5;
const RENDER = { GetBuffer: 3, ReleaseBuffer: 4 } as const;
const S_OK = 0;
const E_NOTIMPL = 0x80004001 | 0;                      // 回调按 int 返回 HRESULT，写成有符号的
const AUDCLNT_E_DEVICE_INVALIDATED = 0x88890004 | 0;   // 端点被拔掉或停用
const AUDCLNT_E_UNSUPPORTED_FORMAT = 0x88890008 | 0;   // 端点不收这种格式
const TARGET_BYTES = 64;                               // 假的 GetBuffer 交出的那块内存的字节数

// 回调的原型，照 Windows SDK 的 mmdeviceapi.h、audioclient.h：REFERENCE_TIME 是 64 位整数，帧数和标志是 32 位无符号整数
const FAKE_PROTOS = {
  other: koffi.proto('int __stdcall FakeAudioOther(void *self)'),
  activate: koffi.proto('int __stdcall FakeAudioActivate(void *self, const void *iid, uint32 context, void *params, void **object)'),
  initialize: koffi.proto('int __stdcall FakeAudioInitialize(void *self, int mode, uint32 flags, int64 duration, int64 period, const void *format, const void *session)'),
  count: koffi.proto('int __stdcall FakeAudioCount(void *self, uint32 *frames)'),
  pointer: koffi.proto('int __stdcall FakeAudioPointer(void *self, void **out)'),
  service: koffi.proto('int __stdcall FakeAudioGetService(void *self, const void *iid, void **object)'),
  getBuffer: koffi.proto('int __stdcall FakeAudioGetBuffer(void *self, uint32 frames, void **data)'),
  releaseBuffer: koffi.proto('int __stdcall FakeAudioReleaseBuffer(void *self, uint32 frames, uint32 flags)'),
};

type Handler = readonly [TypeObject, (...args: never[]) => number];

// 回调收到的 GUID 指针 → GUID 的文字写法(小写)
function guidAt(ptr: bigint): string {
  const g = koffi.decode(ptr, 'GUID') as { d1: number; d2: number; d3: number; d4: ArrayLike<number> };
  const hex = (n: number, digits: number): string => n.toString(16).padStart(digits, '0');
  const bytes = Array.from(g.d4, b => hex(b, 2));
  return `${hex(g.d1, 8)}-${hex(g.d2, 4)}-${hex(g.d3, 4)}-${bytes.slice(0, 2).join('')}-${bytes.slice(2).join('')}`;
}

// 回调收到的指针处的 count 个字节
const bytesAt = (ptr: bigint, count: number): number[] => Array.from(koffi.decode(ptr, koffi.array('uint8', count)) as ArrayLike<number>);

// 三个假对象和它们收到的调用
interface Rig {
  device: Device;
  calls: unknown[][];      // 按先后记着每次调用：['对象.方法', 参数…]；没用到的项记成 ['对象.other', 序号]
  target: Buffer;          // GetBuffer 交出的那块内存
  close(): void;           // 放掉登记的回调
}

// 假对象怎么回答
interface Plan {
  frames?: number;                                 // GetBufferSize 交出的数
  padding?: number;                                // GetCurrentPadding 交出的数
  mix?: bigint;                                    // GetMixFormat 交出的指针
  fail?: Readonly<Record<string, number>>;         // '对象.方法' → 它返回的 HRESULT(默认 S_OK)
}

function rig(plan: Plan = {}): Rig {
  const calls: unknown[][] = [];
  const registered: bigint[] = [];
  const memory: Buffer[] = [];   // 对象和虚表的内存，回调放掉之前留着引用
  const target = Buffer.alloc(TARGET_BYTES);
  const result = (name: string): number => plan.fail?.[name] ?? S_OK;

  // 一个对象：开头是虚表的地址；handlers 里没有的项是记下序号、返回 E_NOTIMPL 的回调，Release 记成 '对象.Release'
  const object = (name: string, slots: number, handlers: Readonly<Record<number, Handler>>): bigint => {
    const vtable = Buffer.alloc(slots * PTR_SIZE);
    const head = Buffer.alloc(PTR_SIZE);
    for (let slot = 0; slot < slots; slot++) {
      const [type, fn]: Handler = handlers[slot] ?? [FAKE_PROTOS.other, () => {
        calls.push(slot === RELEASE_SLOT ? [`${name}.Release`] : [`${name}.other`, slot]);
        return slot === RELEASE_SLOT ? 0 : E_NOTIMPL;
      }];
      const callback = koffi.register(fn, koffi.pointer(type));
      registered.push(callback);
      vtable.writeBigUInt64LE(callback, slot * PTR_SIZE);
    }
    head.writeBigUInt64LE(koffi.address(vtable));
    memory.push(head, vtable);
    return koffi.address(head);
  };
  // 没有别的参数的方法
  const plain = (name: string): Handler => [FAKE_PROTOS.other, () => {
    calls.push([name]);
    return result(name);
  }];

  const render = object('Render', RENDER_SLOTS, {
    [RENDER.GetBuffer]: [FAKE_PROTOS.getBuffer, (_self: bigint, frames: number, out: bigint) => {
      calls.push(['Render.GetBuffer', frames]);
      koffi.encode(out, 'void *', koffi.address(target));
      return result('Render.GetBuffer');
    }],
    // 记下这一刻那块内存开头的字节：采样在 ReleaseBuffer 之前就复制进去了
    [RENDER.ReleaseBuffer]: [FAKE_PROTOS.releaseBuffer, (_self: bigint, frames: number, flags: number) => {
      calls.push(['Render.ReleaseBuffer', frames, flags, target.subarray(0, frames * 2).toString('hex')]);
      return result('Render.ReleaseBuffer');
    }],
  });
  const client = object('Client', CLIENT_SLOTS, {
    [CLIENT.Initialize]: [FAKE_PROTOS.initialize, (_self: bigint, mode: number, flags: number, duration: number | bigint, period: number | bigint,
      format: bigint, session: bigint | null) => {
      calls.push(['Client.Initialize', mode, flags, Number(duration), Number(period), bytesAt(format, WAVEFORMATEX_BYTES), session]);
      return result('Client.Initialize');
    }],
    [CLIENT.GetBufferSize]: [FAKE_PROTOS.count, (_self: bigint, out: bigint) => {
      calls.push(['Client.GetBufferSize']);
      koffi.encode(out, 'uint32', plan.frames ?? 0);
      return result('Client.GetBufferSize');
    }],
    [CLIENT.GetCurrentPadding]: [FAKE_PROTOS.count, (_self: bigint, out: bigint) => {
      calls.push(['Client.GetCurrentPadding']);
      koffi.encode(out, 'uint32', plan.padding ?? 0);
      return result('Client.GetCurrentPadding');
    }],
    [CLIENT.GetMixFormat]: [FAKE_PROTOS.pointer, (_self: bigint, out: bigint) => {
      calls.push(['Client.GetMixFormat']);
      koffi.encode(out, 'void *', plan.mix ?? null);
      return result('Client.GetMixFormat');
    }],
    [CLIENT.Start]: plain('Client.Start'),
    [CLIENT.Stop]: plain('Client.Stop'),
    [CLIENT.Reset]: plain('Client.Reset'),
    [CLIENT.GetService]: [FAKE_PROTOS.service, (_self: bigint, iid: bigint, out: bigint) => {
      calls.push(['Client.GetService', guidAt(iid)]);
      koffi.encode(out, 'void *', render);
      return result('Client.GetService');
    }],
  });
  const device = object('Device', DEVICE_SLOTS, {
    [ACTIVATE_SLOT]: [FAKE_PROTOS.activate, (_self: bigint, iid: bigint, context: number, params: bigint | null, out: bigint) => {
      calls.push(['Device.Activate', guidAt(iid), context, params]);
      koffi.encode(out, 'void *', client);
      return result('Device.Activate');
    }],
  });
  return {
    device: new Com(device, MM_METHODS.IMMDevice),
    calls,
    target,
    close() {
      for (const callback of registered.splice(0)) koffi.unregister(callback);
      memory.length = 0;
    },
  };
}

// 开流时各调用的参数
const OPEN_CALLS: readonly unknown[][] = [
  ['Device.Activate', '1cb9ad4c-dbfa-4c32-b178-c2f568a703b2', 0x17, null],
  ['Client.Initialize', 0, 0x88080000, 2_000_000, 0, [1, 0, 1, 0, 0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0, 0, 0], null],
  ['Client.GetBufferSize'],
  ['Client.GetService', 'f294acfc-3146-4483-a7bf-addca7c260e2'],
];

test('开流：Activate 要 IAudioClient，Initialize 是共享模式、三个标志、200 毫秒、周期 0、48 kHz 单声道 16 位的格式、空的会话 ID', { skip: !WINDOWS }, () => {
  const fake = rig({ frames: 9600 });
  try {
    const stream = openRender(fake.device);
    assert.deepEqual(fake.calls, OPEN_CALLS);
    assert.equal(stream.frames, 9600);
    // 写死的数和源码的常量对得上
    assert.equal(MM.CLSCTX_ALL, 0x17);
    assert.equal(BUFFER_MS, 200);
    assert.equal((CONSTANTS.AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | CONSTANTS.AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY | CONSTANTS.AUDCLNT_STREAMFLAGS_NOPERSIST) >>> 0,
      0x88080000);
    stream.close();
  } finally {
    fake.close();
  }
});

test('流：padding 每次都调 GetCurrentPadding，给出它交出的数', { skip: !WINDOWS }, () => {
  const fake = rig({ frames: 9600, padding: 1234 });
  try {
    const stream = openRender(fake.device);
    fake.calls.length = 0;
    assert.equal(stream.padding(), 1234);
    assert.equal(stream.padding(), 1234);
    assert.deepEqual(fake.calls, [['Client.GetCurrentPadding'], ['Client.GetCurrentPadding']]);
    stream.close();
  } finally {
    fake.close();
  }
});

test('流：write 按采样数调 GetBuffer，采样复制到它交出的内存，按同样的个数、标志 0 调 ReleaseBuffer', { skip: !WINDOWS }, () => {
  const fake = rig({ frames: 9600 });
  try {
    const stream = openRender(fake.device);
    fake.calls.length = 0;
    stream.write(Int16Array.of(1, -2, 0x1234, -32768, 32767));
    assert.deepEqual(fake.calls, [['Render.GetBuffer', 5], ['Render.ReleaseBuffer', 5, 0, '0100feff34120080ff7f']]);
    assert.deepEqual([...fake.target.subarray(0, 10)], [0x01, 0x00, 0xfe, 0xff, 0x34, 0x12, 0x00, 0x80, 0xff, 0x7f]);
    assert.ok(fake.target.subarray(10).every(b => b === 0), '采样后面的字节没动');
    stream.close();
  } finally {
    fake.close();
  }
});

test('流：write 收到的是一个数组中间的一段时，只写这一段', { skip: !WINDOWS }, () => {
  const fake = rig({ frames: 9600 });
  try {
    const stream = openRender(fake.device);
    fake.calls.length = 0;
    const whole = Int16Array.of(100, 200, 300, 400, 500, 600);
    stream.write(whole.subarray(2, 5));
    assert.deepEqual(fake.calls, [['Render.GetBuffer', 3], ['Render.ReleaseBuffer', 3, 0, '2c019001f401']]);
    assert.ok(fake.target.subarray(6).every(b => b === 0), '采样后面的字节没动');
    stream.close();
  } finally {
    fake.close();
  }
});

test('流：write 空数组时什么都不调', { skip: !WINDOWS }, () => {
  const fake = rig({ frames: 9600 });
  try {
    const stream = openRender(fake.device);
    fake.calls.length = 0;
    stream.write(new Int16Array(0));
    assert.deepEqual(fake.calls, []);
    assert.ok(fake.target.every(b => b === 0));
    stream.close();
  } finally {
    fake.close();
  }
});

test('流：start、stop、reset 各调 IAudioClient 的 Start、Stop、Reset(虚表第 10、11、12 项)', { skip: !WINDOWS }, () => {
  const fake = rig({ frames: 9600 });
  try {
    const stream = openRender(fake.device);
    fake.calls.length = 0;
    stream.start();
    stream.stop();
    stream.reset();
    stream.start();
    assert.deepEqual(fake.calls, [['Client.Start'], ['Client.Stop'], ['Client.Reset'], ['Client.Start']]);
    stream.close();
  } finally {
    fake.close();
  }
});

test('流：close 把 IAudioRenderClient 和 IAudioClient 各放掉一次，端点不放', { skip: !WINDOWS }, () => {
  const fake = rig({ frames: 9600 });
  try {
    const stream = openRender(fake.device);
    stream.start();
    stream.write(Int16Array.of(7));
    stream.stop();
    fake.calls.length = 0;
    stream.close();
    assert.deepEqual(fake.calls, [['Render.Release'], ['Client.Release']]);
  } finally {
    fake.close();
  }
});

test('开流：Initialize 失败时抛出带 IAudioClient.Initialize 和 HRESULT 的错误，IAudioClient 放掉一次，后面的不调', { skip: !WINDOWS }, () => {
  const fake = rig({ fail: { 'Client.Initialize': AUDCLNT_E_UNSUPPORTED_FORMAT } });
  try {
    assert.throws(() => openRender(fake.device), /^Error: IAudioClient\.Initialize 失败 0x88890008$/);
    assert.deepEqual(fake.calls, [...OPEN_CALLS.slice(0, 2), ['Client.Release']]);
  } finally {
    fake.close();
  }
});

test('开流：GetBufferSize、GetService 失败时抛出带方法名和 HRESULT 的错误，IAudioClient 放掉一次', { skip: !WINDOWS }, () => {
  const size = rig({ fail: { 'Client.GetBufferSize': AUDCLNT_E_DEVICE_INVALIDATED } });
  try {
    assert.throws(() => openRender(size.device), /^Error: GetBufferSize 失败 0x88890004$/);
    assert.deepEqual(size.calls, [...OPEN_CALLS.slice(0, 3), ['Client.Release']]);
  } finally {
    size.close();
  }
  const service = rig({ fail: { 'Client.GetService': AUDCLNT_E_DEVICE_INVALIDATED } });
  try {
    assert.throws(() => openRender(service.device), /^Error: GetService 失败 0x88890004$/);
    assert.deepEqual(service.calls, [...OPEN_CALLS, ['Client.Release']]);
  } finally {
    service.close();
  }
});

test('开流：Activate 失败时抛出带 HRESULT 的错误，别的都不调', { skip: !WINDOWS }, () => {
  const fake = rig({ fail: { 'Device.Activate': AUDCLNT_E_DEVICE_INVALIDATED } });
  try {
    assert.throws(() => openRender(fake.device), /^Error: Activate 失败 0x88890004$/);
    assert.deepEqual(fake.calls, OPEN_CALLS.slice(0, 1));
  } finally {
    fake.close();
  }
});

test('流：开着之后各调用失败时抛出带是哪一步和 HRESULT 的错误；GetBuffer 失败时不调 ReleaseBuffer', { skip: !WINDOWS }, () => {
  const hr = AUDCLNT_E_DEVICE_INVALIDATED;
  const fake = rig({
    frames: 9600,
    fail: { 'Client.GetCurrentPadding': hr, 'Render.GetBuffer': hr, 'Client.Start': hr, 'Client.Stop': hr, 'Client.Reset': hr },
  });
  try {
    const stream = openRender(fake.device);
    fake.calls.length = 0;
    assert.throws(() => stream.padding(), /^Error: GetCurrentPadding 失败 0x88890004$/);
    assert.throws(() => stream.write(Int16Array.of(1, 2)), /^Error: GetBuffer 失败 0x88890004$/);
    assert.throws(() => stream.start(), /^Error: IAudioClient\.Start 失败 0x88890004$/);
    assert.throws(() => stream.stop(), /^Error: IAudioClient\.Stop 失败 0x88890004$/);
    assert.throws(() => stream.reset(), /^Error: IAudioClient\.Reset 失败 0x88890004$/);
    assert.deepEqual(fake.calls, [['Client.GetCurrentPadding'], ['Render.GetBuffer', 2], ['Client.Start'], ['Client.Stop'], ['Client.Reset']]);
    assert.ok(fake.target.every(b => b === 0), 'GetBuffer 失败时不往那块内存写');
    fake.calls.length = 0;
    stream.close();
    assert.deepEqual(fake.calls, [['Render.Release'], ['Client.Release']]);
  } finally {
    fake.close();
  }
});

test('流：ReleaseBuffer 失败时 write 抛出带 IAudioRenderClient.ReleaseBuffer 和 HRESULT 的错误', { skip: !WINDOWS }, () => {
  const fake = rig({ frames: 9600, fail: { 'Render.ReleaseBuffer': AUDCLNT_E_DEVICE_INVALIDATED } });
  try {
    const stream = openRender(fake.device);
    assert.throws(() => stream.write(Int16Array.of(1)), /^Error: IAudioRenderClient\.ReleaseBuffer 失败 0x88890004$/);
    stream.close();
  } finally {
    fake.close();
  }
});

// COM 的分配器分出的一块内存，里面是 bytes(mixFormat 读完用 CoTaskMemFree 放掉它)
function taskMemory(bytes: Buffer): bigint {
  const alloc = loadLib('ole32.dll').func('void *__stdcall CoTaskMemAlloc(size_t bytes)') as (bytes: number) => unknown;
  const ptr = alloc(bytes.length);
  assert.equal(typeof ptr, 'bigint');
  koffi.encode(ptr, koffi.array('uint8', bytes.length), [...bytes]);
  return ptr as bigint;
}

test('混音格式：Activate 要 IAudioClient，读出 GetMixFormat 交出的格式，IAudioClient 放掉一次', { skip: !WINDOWS }, () => {
  // 系统的混音格式通常是 WAVE_FORMAT_EXTENSIBLE：开头 18 个字节之后还有 22 个字节
  const extensible = Buffer.concat([extensibleHead(2, 48000, 32), Buffer.alloc(EXTENSIBLE_EXTRA, 0xee)]);
  const fake = rig({ mix: taskMemory(extensible) });
  try {
    assert.deepEqual(mixFormat(fake.device), { tag: 0xfffe, channels: 2, rate: 48000, bits: 32 });
    assert.deepEqual(fake.calls, [OPEN_CALLS[0], ['Client.GetMixFormat'], ['Client.Release']]);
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

test('混音格式：GetMixFormat 失败时抛出带 HRESULT 的错误，IAudioClient 放掉一次；Activate 失败时别的都不调', { skip: !WINDOWS }, () => {
  const format = rig({ fail: { 'Client.GetMixFormat': AUDCLNT_E_DEVICE_INVALIDATED } });
  try {
    assert.throws(() => mixFormat(format.device), /^Error: GetMixFormat 失败 0x88890004$/);
    assert.deepEqual(format.calls, [OPEN_CALLS[0], ['Client.GetMixFormat'], ['Client.Release']]);
  } finally {
    format.close();
  }
  const activate = rig({ fail: { 'Device.Activate': AUDCLNT_E_DEVICE_INVALIDATED } });
  try {
    assert.throws(() => mixFormat(activate.device), /^Error: Activate 失败 0x88890004$/);
    assert.deepEqual(activate.calls, [OPEN_CALLS[0]]);
  } finally {
    activate.close();
  }
});
