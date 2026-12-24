// 假的 IMMDevice、IAudioClient、IAudioRenderClient：对象和虚表由 koffi 的回调搭成，记录收到的每次调用。
// 播放端点的流(virtual-mic-audio-client.test.ts)和混音格式(mix-format.test.ts)的测试共用；不接触本机的音频设备。

import koffi, { type TypeObject } from 'koffi';
import { Com } from '../src/native/com.ts';
import { PTR_SIZE } from '../src/native/ffi.ts';
import { WAVEFORMATEX_BYTES } from '../src/main/virtual-mic/audio-client.ts';
import { type Device, METHODS as MM_METHODS } from '../src/main/virtual-mic/endpoints.ts';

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
export const AUDCLNT_E_DEVICE_INVALIDATED = 0x88890004 | 0;   // 端点被拔掉或停用
export const AUDCLNT_E_UNSUPPORTED_FORMAT = 0x88890008 | 0;   // 端点不收这种格式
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
export interface Rig {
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

export function rig(plan: Plan = {}): Rig {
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
