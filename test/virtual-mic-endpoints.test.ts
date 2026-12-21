// Windows 的音频端点(src/main/virtual-mic/endpoints.ts)：端点状态的对应、设备接口名字前的序号、PROPVARIANT 里文字和数的读法；
// 用到的 COM 接口的方法顺序、ID 和常量和 Windows SDK 头文件比对(装着 SDK 时)；
// 音量的读和设、各种调用的包装对着测试用回调搭的假 IAudioEndpointVolume。不碰本机的音频设备。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import koffi, { type TypeObject } from 'koffi';
import type { VirtualMicEndpointState } from '../src/shared/types.ts';
import { Com, IUNKNOWN_METHODS } from '../src/xr/native/com.ts';
import { loadLib, PTR_SIZE } from '../src/xr/native/ffi.ts';
import {
  CONSTANTS, endpointState, IDS, METHODS, numberCall, objectCall, plainInterfaceName, readVolume, setVolume, variantNumber, variantText,
  withObject, type Volume,
} from '../src/main/virtual-mic/endpoints.ts';

const KITS = 'C:/Program Files (x86)/Windows Kits/10/Include';   // Windows SDK 头文件的位置
const NO_SDK = '这台机器没装 Windows SDK';
const VT_EMPTY = 0;    // PROPVARIANT 里没有值
const VT_I4 = 3;       // PROPVARIANT 里是 32 位有符号整数
const VT_BSTR = 8;     // PROPVARIANT 里是 BSTR
const VT_LPSTR = 30;   // PROPVARIANT 里是以零结尾的 8 位文字的指针

// 接口 → 声明它的头文件
const HEADERS: Readonly<Record<keyof typeof METHODS, string>> = {
  IMMDeviceEnumerator: 'um/mmdeviceapi.h',
  IMMDeviceCollection: 'um/mmdeviceapi.h',
  IMMDevice: 'um/mmdeviceapi.h',
  IPropertyStore: 'um/propsys.h',
  IAudioEndpointVolume: 'um/endpointvolume.h',
};

// 装着的 Windows SDK 里的一个头文件：从新到旧找各版本，取第一个有这个文件的；都没有时为 null
function sdkHeader(file: string): string | null {
  const versions = fs.existsSync(KITS) ? fs.readdirSync(KITS).filter(d => /^10\./.test(d)).sort().reverse() : [];
  const full = versions.map(version => path.join(KITS, version, file)).find(f => fs.existsSync(f));
  return full === undefined ? null : fs.readFileSync(full, 'utf8');
}

// 头文件里写的数(十进制或 0x 开头，可带 L、U 后缀)；没找到时是 NaN
const num = (text: string | undefined): number => Number((text ?? 'NaN').replace(/[uUlL]+$/, ''));

// 一组数(GUID 的 32 位、两个 16 位、八个 8 位)→ GUID 的文字写法(小写)
function guidText(values: readonly number[]): string {
  const hex = (n: number | undefined, digits: number): string => (n ?? 0).toString(16).padStart(digits, '0');
  const bytes = values.slice(3, 11).map(b => hex(b, 2));
  return `${hex(values[0], 8)}-${hex(values[1], 4)}-${hex(values[2], 4)}-${bytes.slice(0, 2).join('')}-${bytes.slice(2).join('')}`;
}

// 头文件里 DEFINE_PROPERTYKEY 定的属性键；没有这一条或项数不对时为 null
function propertyKey(text: string, name: string): { fmtid: string; pid: number | undefined } | null {
  const values = new RegExp(`DEFINE_PROPERTYKEY\\(\\s*${name}\\s*,([^)]*)\\)`).exec(text)?.[1]?.split(',').map(s => num(s.trim()));
  return values?.length === 12 ? { fmtid: guidText(values), pid: values[11] } : null;
}

// 24 个字节的 PROPVARIANT：类型 vt 在开头，值从第 8 个字节起的 8 个字节
function variant(vt: number, value: bigint): Buffer {
  const v = Buffer.alloc(24);
  v.writeUInt16LE(vt, 0);
  v.writeBigUInt64LE(value, 8);
  return v;
}

// 以零结尾的 UTF-16 文字，放在 256 字节的缓冲里(后面都是 0)
function wide(text: string): Buffer {
  const b = Buffer.alloc(256);
  b.write(text, 'utf16le');
  return b;
}

test('端点状态：GetState 的四种值各对一种状态，别的值不认', () => {
  assert.deepEqual([1, 2, 4, 8].map(v => endpointState(v)), ['active', 'disabled', 'notpresent', 'unplugged']);
  for (const value of [0, 3, 6, 0xf, 0x10, -1, 1.5]) assert.equal(endpointState(value), null, String(value));
});

test('设备接口的名字：开头的「2- 」这样的序号去掉，别的写法不动', () => {
  assert.equal(plainInterfaceName('Realtek(R) Audio'), 'Realtek(R) Audio');
  assert.equal(plainInterfaceName('2- Realtek(R) Audio'), 'Realtek(R) Audio');
  assert.equal(plainInterfaceName('12- USB Audio 4'), 'USB Audio 4');
  assert.equal(plainInterfaceName('2- 3- USB Audio'), '3- USB Audio');
  for (const name of ['2-USB Audio', '2 - USB Audio', '- USB Audio', 'USB Audio 2- ', ' 2- USB Audio', 'a2- USB Audio', '']) {
    assert.equal(plainInterfaceName(name), name, name);
  }
});

test('PROPVARIANT：类型是 VT_LPWSTR 并且指针不空时读出文字，别的类型和空指针为 null', () => {
  const text = wide('麦克风 (USB Audio 2)');
  assert.equal(variantText(variant(CONSTANTS.VT_LPWSTR, koffi.address(text))), '麦克风 (USB Audio 2)');
  assert.equal(variantText(variant(CONSTANTS.VT_LPWSTR, 0n)), null);
  for (const vt of [VT_EMPTY, VT_BSTR, VT_LPSTR, CONSTANTS.VT_UI4]) assert.equal(variantText(variant(vt, koffi.address(text))), null, String(vt));
});

test('PROPVARIANT：COM 复制出来的文字照样读得出，PropVariantClear 之后是 VT_EMPTY', { skip: process.platform !== 'win32' }, () => {
  const ole = loadLib('ole32.dll');
  const copy = ole.func('int __stdcall PropVariantCopy(void *dest, const void *src)') as (dest: Buffer, src: Buffer) => unknown;
  const clear = ole.func('int __stdcall PropVariantClear(void *value)') as (value: Buffer) => unknown;
  const text = wide('USB Audio 3');
  const dest = Buffer.alloc(24);
  assert.equal(copy(dest, variant(CONSTANTS.VT_LPWSTR, koffi.address(text))), 0);
  try {
    assert.equal(dest.readUInt16LE(0), CONSTANTS.VT_LPWSTR);
    assert.notEqual(dest.readBigUInt64LE(8), koffi.address(text));   // 复制出来的是 COM 另分配的一份
    assert.equal(variantText(dest), 'USB Audio 3');
  } finally {
    assert.equal(clear(dest), 0);
  }
  assert.equal(dest.readUInt16LE(0), VT_EMPTY);
  assert.equal(variantText(dest), null);
});

test('PROPVARIANT：类型是 VT_UI4 时读出 32 位无符号整数(只取值的前 4 个字节)，别的类型为 null', () => {
  assert.equal(variantNumber(variant(CONSTANTS.VT_UI4, 0n)), 0);
  assert.equal(variantNumber(variant(CONSTANTS.VT_UI4, 4n)), 4);
  assert.equal(variantNumber(variant(CONSTANTS.VT_UI4, 0xffffffffn)), 0xffffffff);
  assert.equal(variantNumber(variant(CONSTANTS.VT_UI4, 0x1234567880000001n)), 0x80000001);
  for (const vt of [VT_EMPTY, VT_I4, VT_BSTR, CONSTANTS.VT_LPWSTR]) assert.equal(variantNumber(variant(vt, 4n)), null, String(vt));
});

test('结构体：PROPERTYKEY 和 Windows SDK 里的一样大，pid 在 GUID 后面', () => {
  assert.equal(koffi.sizeof('PROPERTYKEY'), 20);
  assert.equal(koffi.offsetof('PROPERTYKEY', 'pid'), 16);
});

test('虚表：用到的方法在各接口里的序号', () => {
  const at = (iface: keyof typeof METHODS, method: string): number => (METHODS[iface] as readonly string[]).indexOf(method);
  assert.deepEqual({
    enumEndpoints: at('IMMDeviceEnumerator', 'EnumAudioEndpoints'),
    count: at('IMMDeviceCollection', 'GetCount'), item: at('IMMDeviceCollection', 'Item'),
    activate: at('IMMDevice', 'Activate'), openStore: at('IMMDevice', 'OpenPropertyStore'), state: at('IMMDevice', 'GetState'),
    getValue: at('IPropertyStore', 'GetValue'),
    setLevel: at('IAudioEndpointVolume', 'SetMasterVolumeLevel'), getLevel: at('IAudioEndpointVolume', 'GetMasterVolumeLevel'),
    setMute: at('IAudioEndpointVolume', 'SetMute'), getMute: at('IAudioEndpointVolume', 'GetMute'),
  }, {
    enumEndpoints: 3, count: 3, item: 4, activate: 3, openStore: 4, state: 6, getValue: 5, setLevel: 6, getLevel: 8, setMute: 14, getMute: 15,
  });
  // 每个接口开头都是 IUnknown 的三个方法
  for (const [iface, methods] of Object.entries(METHODS)) assert.deepEqual(methods.slice(0, IUNKNOWN_METHODS.length), [...IUNKNOWN_METHODS], iface);
});

test('虚表：各接口的方法顺序和 Windows SDK 头文件一样', t => {
  if (Object.values(HEADERS).some(file => sdkHeader(file) === null)) {
    t.skip(NO_SDK);
    return;
  }
  for (const [iface, file] of Object.entries(HEADERS)) {
    const text = sdkHeader(file) ?? '';
    const body = new RegExp(`typedef struct ${iface}Vtbl\\s*\\{([\\s\\S]*?)\\}\\s*${iface}Vtbl;`).exec(text)?.[1];
    assert.ok(body, `${file} 里没有 ${iface}Vtbl`);
    assert.deepEqual([...body.matchAll(/\(\s*STDMETHODCALLTYPE\s*\*(\w+)\s*\)/g)].map(m => m[1]), [...METHODS[iface as keyof typeof METHODS]], iface);
  }
});

test('ID：类 ID、接口 ID 和属性键和 Windows SDK 头文件一样', t => {
  const mm = sdkHeader('um/mmdeviceapi.h');
  const volume = sdkHeader('um/endpointvolume.h');
  const keys = sdkHeader('um/functiondiscoverykeys_devpkey.h');
  if (mm === null || volume === null || keys === null) {
    t.skip(NO_SDK);
    return;
  }
  const uuid = (text: string, pattern: RegExp): string | undefined => pattern.exec(text)?.[1]?.toLowerCase();
  assert.equal(uuid(mm, /DECLSPEC_UUID\("([\w-]+)"\)\s*MMDeviceEnumerator\s*;/), IDS.MMDeviceEnumerator);
  assert.equal(uuid(mm, /MIDL_INTERFACE\("([\w-]+)"\)\s*IMMDeviceEnumerator\s*:/), IDS.IMMDeviceEnumerator);
  assert.equal(uuid(volume, /MIDL_INTERFACE\("([\w-]+)"\)\s*IAudioEndpointVolume\s*:/), IDS.IAudioEndpointVolume);
  assert.deepEqual(propertyKey(keys, 'PKEY_DeviceInterface_FriendlyName'), IDS.DeviceInterfaceFriendlyName);
  assert.deepEqual(propertyKey(keys, 'PKEY_Device_FriendlyName'), IDS.DeviceFriendlyName);
  assert.deepEqual(propertyKey(keys, 'PKEY_Device_DeviceDesc'), IDS.DeviceDesc);
  assert.deepEqual(propertyKey(mm, 'PKEY_AudioEndpoint_FormFactor'), IDS.EndpointFormFactor);
});

test('常量：和 Windows SDK 头文件一样', t => {
  const mm = sdkHeader('um/mmdeviceapi.h');
  const storage = sdkHeader('um/coml2api.h');
  const com = sdkHeader('um/combaseapi.h');
  const obj = sdkHeader('um/objbase.h');
  const types = sdkHeader('shared/wtypes.h');
  const base = sdkHeader('shared/WTypesbase.h');
  const errors = sdkHeader('shared/winerror.h');
  if (mm === null || storage === null || com === null || obj === null || types === null || base === null || errors === null) {
    t.skip(NO_SDK);
    return;
  }
  const define = (text: string, name: string): number => num(new RegExp(`#define\\s+${name}\\s+(\\w+)`).exec(text)?.[1]);
  const member = (text: string, name: string): number => num(new RegExp(`\\b${name}\\s*=\\s*(\\w+)`).exec(text)?.[1]);

  const states: Record<string, VirtualMicEndpointState> = { ACTIVE: 'active', DISABLED: 'disabled', NOTPRESENT: 'notpresent', UNPLUGGED: 'unplugged' };
  for (const [name, state] of Object.entries(states)) assert.equal(endpointState(define(mm, `DEVICE_STATE_${name}`)), state, name);
  assert.equal(define(mm, 'DEVICE_STATEMASK_ALL'), CONSTANTS.DEVICE_STATEMASK_ALL);
  // EDataFlow：eRender 写的是数，eCapture = eRender + 1
  assert.match(mm, /\beRender\s*=\s*\d+\s*,\s*eCapture\s*=\s*\(\s*eRender\s*\+\s*1\s*\)/);
  assert.equal(member(mm, 'eRender'), CONSTANTS.eRender);
  assert.equal(member(mm, 'eRender') + 1, CONSTANTS.eCapture);
  assert.equal(define(storage, 'STGM_READ'), CONSTANTS.STGM_READ);
  // CLSCTX_ALL(有 DCOM 时的那一条)是四种的并
  const all = /#define\s+CLSCTX_ALL\s+\(([^)]*)\)/.exec(com)?.[1]?.split('|').map(s => s.replace(/\\/g, '').trim()) ?? [];
  assert.deepEqual(all, ['CLSCTX_INPROC_SERVER', 'CLSCTX_INPROC_HANDLER', 'CLSCTX_LOCAL_SERVER', 'CLSCTX_REMOTE_SERVER']);
  assert.equal(all.reduce((sum, name) => sum | member(base, name), 0), CONSTANTS.CLSCTX_ALL);
  assert.match(obj, /\bCOINIT_MULTITHREADED\s*=\s*COINITBASE_MULTITHREADED\b/);
  assert.equal(member(com, 'COINITBASE_MULTITHREADED'), CONSTANTS.COINIT_MULTITHREADED);
  assert.equal(member(types, 'VT_UI4'), CONSTANTS.VT_UI4);
  assert.equal(member(types, 'VT_LPWSTR'), CONSTANTS.VT_LPWSTR);
  assert.equal(num(/#define\s+RPC_E_CHANGED_MODE\s+_HRESULT_TYPEDEF_\((\w+)\)/.exec(errors)?.[1]), CONSTANTS.RPC_E_CHANGED_MODE);
});

// ---------- 假的 IAudioEndpointVolume ----------

const VOLUME_SLOTS = 21;   // Windows SDK 里 IAudioEndpointVolume 虚表的项数(含 IUnknown 的 3 项)
// 用到的四个方法在虚表里的序号，照 Windows SDK 写死(不取 METHODS：METHODS 由上面的测试和头文件比对)
const SLOT = { SetMasterVolumeLevel: 6, GetMasterVolumeLevel: 8, SetMute: 14, GetMute: 15 } as const;
const RELEASE_SLOT = 2;    // IUnknown 的 Release 在虚表里的序号
const S_OK = 0;
const E_NOTIMPL = 0x80004001 | 0;        // 回调按 int 返回 HRESULT，写成有符号的
const E_ACCESSDENIED = 0x80070005 | 0;

// 回调的原型，照 Windows SDK 的 endpointvolume.h：音量是 float，事件上下文是 LPCGUID，静音是 BOOL(int)
const FAKE_PROTOS = {
  other: koffi.proto('int __stdcall FakeVolumeOther(void *self)'),
  setLevel: koffi.proto('int __stdcall FakeVolumeSetMasterVolumeLevel(void *self, float level, const void *context)'),
  getLevel: koffi.proto('int __stdcall FakeVolumeGetMasterVolumeLevel(void *self, float *level)'),
  setMute: koffi.proto('int __stdcall FakeVolumeSetMute(void *self, int mute, const void *context)'),
  getMute: koffi.proto('int __stdcall FakeVolumeGetMute(void *self, int *mute)'),
};

// 测试用回调搭的 IAudioEndpointVolume：对象开头是虚表的地址，虚表的四项是上面的回调，别的项是记下序号、返回 E_NOTIMPL 的回调。
// calls 按先后记着每次调用：[方法名, this, 参数…]；别的项记成 ['other', this, 序号]
interface FakeVolume {
  volume: Volume;
  self: bigint;                 // 对象的地址
  calls: unknown[][];
  memory: readonly Buffer[];    // 对象和虚表的内存，用完之前留着引用
  close(): void;                // 放掉登记的回调
}

// level、mute：Get* 交出的音量(dB)和静音；fail：各方法返回的 HRESULT(默认 S_OK)
function fakeVolume(level: number, mute: number, fail: Partial<Record<keyof typeof SLOT, number>> = {}): FakeVolume {
  const calls: unknown[][] = [];
  const registered: bigint[] = [];
  const vtable = Buffer.alloc(VOLUME_SLOTS * PTR_SIZE);
  const object = Buffer.alloc(PTR_SIZE);
  const put = (slot: number, type: TypeObject, fn: (...args: never[]) => number): void => {
    const callback = koffi.register(fn, koffi.pointer(type));
    registered.push(callback);
    vtable.writeBigUInt64LE(callback, slot * PTR_SIZE);
  };
  const used: readonly number[] = Object.values(SLOT);
  for (let slot = 0; slot < VOLUME_SLOTS; slot++) {
    if (used.includes(slot)) continue;
    put(slot, FAKE_PROTOS.other, (self: bigint) => {
      calls.push(['other', self, slot]);
      return E_NOTIMPL;
    });
  }
  put(SLOT.SetMasterVolumeLevel, FAKE_PROTOS.setLevel, (self: bigint, db: number, context: bigint | null) => {
    calls.push(['SetMasterVolumeLevel', self, db, context]);
    return fail.SetMasterVolumeLevel ?? S_OK;
  });
  put(SLOT.GetMasterVolumeLevel, FAKE_PROTOS.getLevel, (self: bigint, out: bigint) => {
    calls.push(['GetMasterVolumeLevel', self]);
    koffi.encode(out, 'float', level);
    return fail.GetMasterVolumeLevel ?? S_OK;
  });
  put(SLOT.SetMute, FAKE_PROTOS.setMute, (self: bigint, value: number, context: bigint | null) => {
    calls.push(['SetMute', self, value, context]);
    return fail.SetMute ?? S_OK;
  });
  put(SLOT.GetMute, FAKE_PROTOS.getMute, (self: bigint, out: bigint) => {
    calls.push(['GetMute', self]);
    koffi.encode(out, 'int', mute);
    return fail.GetMute ?? S_OK;
  });
  object.writeBigUInt64LE(koffi.address(vtable));
  const self = koffi.address(object);
  return {
    volume: new Com(self, METHODS.IAudioEndpointVolume),
    self,
    calls,
    memory: [object, vtable],
    close() {
      for (const callback of registered.splice(0)) koffi.unregister(callback);
    },
  };
}

test('音量：setVolume 调虚表第 6、14 项，音量按 32 位浮点数交出，静音是 0 或 1，事件上下文是空指针', () => {
  const fake = fakeVolume(0, 0);
  try {
    setVolume(fake.volume, -7.25, true);
    setVolume(fake.volume, 0.1, false);
    setVolume(fake.volume, 0, false);
    const { self } = fake;
    assert.deepEqual(fake.calls, [
      ['SetMasterVolumeLevel', self, -7.25, null], ['SetMute', self, 1, null],
      ['SetMasterVolumeLevel', self, Math.fround(0.1), null], ['SetMute', self, 0, null],
      ['SetMasterVolumeLevel', self, 0, null], ['SetMute', self, 0, null],
    ]);
  } finally {
    fake.close();
  }
});

test('音量：readVolume 调虚表第 8、15 项，读出 32 位浮点数的音量，静音不是 0 就算', () => {
  for (const [level, mute] of [[-7.25, 1], [30, 0], [0.1, 2]] as const) {
    const fake = fakeVolume(level, mute);
    try {
      assert.deepEqual(readVolume(fake.volume), { db: Math.fround(level), mute: mute !== 0 });
      assert.deepEqual(fake.calls, [['GetMasterVolumeLevel', fake.self], ['GetMute', fake.self]]);
    } finally {
      fake.close();
    }
  }
});

test('音量：SetMasterVolumeLevel 失败时抛出带 HRESULT 的错误，不再设静音；SetMute 失败时也抛出', () => {
  const level = fakeVolume(0, 0, { SetMasterVolumeLevel: E_ACCESSDENIED });
  try {
    assert.throws(() => setVolume(level.volume, 0, false), /^Error: SetMasterVolumeLevel 失败 0x80070005$/);
    assert.deepEqual(level.calls.map(c => c[0]), ['SetMasterVolumeLevel']);
  } finally {
    level.close();
  }
  const mute = fakeVolume(0, 0, { SetMute: E_ACCESSDENIED });
  try {
    assert.throws(() => setVolume(mute.volume, 0, false), /^Error: SetMute 失败 0x80070005$/);
    assert.deepEqual(mute.calls.map(c => c[0]), ['SetMasterVolumeLevel', 'SetMute']);
  } finally {
    mute.close();
  }
});

test('音量：GetMasterVolumeLevel 失败时 readVolume 抛出带 HRESULT 的错误，不再读静音；GetMute 失败时也抛出', () => {
  const level = fakeVolume(0, 0, { GetMasterVolumeLevel: E_ACCESSDENIED });
  try {
    assert.throws(() => readVolume(level.volume), /^Error: GetMasterVolumeLevel 失败 0x80070005$/);
    assert.deepEqual(level.calls.map(c => c[0]), ['GetMasterVolumeLevel']);
  } finally {
    level.close();
  }
  const mute = fakeVolume(0, 0, { GetMute: E_ACCESSDENIED });
  try {
    assert.throws(() => readVolume(mute.volume), /^Error: GetMute 失败 0x80070005$/);
    assert.deepEqual(mute.calls.map(c => c[0]), ['GetMasterVolumeLevel', 'GetMute']);
  } finally {
    mute.close();
  }
});

test('调用的包装：numberCall 给出输出的数；方法失败时 numberCall、objectCall 抛出带方法名和 HRESULT 的错误', () => {
  const fake = fakeVolume(-3.5, 1);
  try {
    assert.equal(numberCall(fake.volume, 'GetMute', 'int __stdcall FakeCallGetMute(void *self, _Out_ int *mute)'), 1);
    assert.equal(numberCall(fake.volume, 'GetMasterVolumeLevel', 'int __stdcall FakeCallGetLevel(void *self, _Out_ float *db)'), -3.5);
    // 虚表第 5 项(GetChannelCount)是返回 E_NOTIMPL 的回调
    assert.throws(() => numberCall(fake.volume, 'GetChannelCount', 'int __stdcall FakeCallGetChannelCount(void *self, _Out_ uint32 *count)'),
      /^Error: GetChannelCount 失败 0x80004001$/);
    assert.throws(() => objectCall(fake.volume, 'QueryHardwareSupport', 'int __stdcall FakeCallObject(void *self, _Out_ void **object)'),
      /^Error: QueryHardwareSupport 失败 0x80004001$/);
    assert.deepEqual(fake.calls, [['GetMute', fake.self], ['GetMasterVolumeLevel', fake.self], ['other', fake.self, 5], ['other', fake.self, 19]]);
  } finally {
    fake.close();
  }
});

test('调用的包装：withObject 把指针包成 Com 交给 use，用完调一次 Release，use 抛出时也调', () => {
  const fake = fakeVolume(12, 0);
  try {
    const got = withObject(fake.self, METHODS.IAudioEndpointVolume, volume => {
      assert.equal(volume.ptr, fake.self);
      return readVolume(volume);
    });
    assert.deepEqual(got, { db: 12, mute: false });
    assert.deepEqual(fake.calls, [['GetMasterVolumeLevel', fake.self], ['GetMute', fake.self], ['other', fake.self, RELEASE_SLOT]]);
    fake.calls.length = 0;
    assert.throws(() => withObject(fake.self, METHODS.IAudioEndpointVolume, () => {
      throw new Error('use 出错');
    }), /^Error: use 出错$/);
    assert.deepEqual(fake.calls, [['other', fake.self, RELEASE_SLOT]]);
  } finally {
    fake.close();
  }
});
