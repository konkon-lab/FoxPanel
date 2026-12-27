// 拿 vendor/openvr/openvr_capi.h 核对 VR 运行时 src/xr/native/ 里手写的 koffi 声明(structs.ts 的结构体和常量、protos.ts 的函数原型)：
// 每个结构体的大小、对齐、字段(名字、偏移、类型)，每条函数原型的调用约定、参数个数、各参数和返回值的基本类型，
// 以及 fntables.ts 里的方法顺序。按 64 位 Windows 的布局算(头文件里的 #pragma pack 只对 Linux 和 macOS 生效)。
// 后半部分把 src/xr/native.ts 的 NativeVr 和 eye.ts 的 EyeSource 接在假函数表上，核对交给原生函数的参数和缓冲。

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import koffi, { type TypeObject } from 'koffi';
import { NativeVr } from '../src/xr/native.ts';
import type { Quad } from '../src/xr/backend.ts';
import { EyeSource, MirrorError } from '../src/xr/native/eye.ts';
import {
  APP_BACKGROUND, APP_OVERLAY, COMPOSITOR_OK, CONFIG_LIVE, EVENT_QUIT, EVENT_ROOM_SETUP, EVENT_STANDING_RESET, EYE_LEFT, EYE_RIGHT, FLAG_NO_BACKSIDE, HMD_DEVICE, MAX_DEVICES,
  INIT_INTERFACE_NOT_FOUND, OPENVR_VERSION,
  ORIGIN_RAW, ORIGIN_STANDING, OVERLAY_KEY_IN_USE, PRIORITY_BLOCK, PROP_DISPLAY_FREQUENCY, PROP_MODEL_NUMBER, PROP_RENDER_MODEL, PROP_UNIVERSE_ID, ROLE_LEFT, ROLE_RIGHT,
  TEXTURE_DIRECTX, TRACKING_OK, matrixOf, type RawPose,
} from '../src/xr/native/structs.ts';
import * as structs from '../src/xr/native/structs.ts';
import { closeOpenVr, openTables, runtimeRunning, useOpenVrDll } from '../src/xr/native/entry.ts';
import { ENTRY_PROTOS, INTERFACES, PROTOS, type Tables } from '../src/xr/native/protos.ts';
import type { Mat34 } from '../src/shared/xr-mat.ts';
import {
  IVRApplications_METHODS, IVRApplications_VERSION, IVRInput_METHODS, IVRInput_VERSION, IVROverlay_METHODS, IVROverlay_VERSION,
  IVRRenderModels_METHODS, IVRRenderModels_VERSION, IVRSystem_METHODS, IVRSystem_VERSION, IVRChaperoneSetup_METHODS, IVRChaperoneSetup_VERSION,
  IVRCompositor_METHODS, IVRCompositor_VERSION,
} from '../src/xr/native/fntables.ts';
import { proto } from '../src/native/ffi.ts';
import { withoutComments } from '../scripts/c-headers.ts';
import { near } from './poses.ts';

const read = (file: string): string => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// 不含注释的头文件
const code = withoutComments(read('../vendor/openvr/openvr_capi.h'));

const POINTER_BYTES = 8;   // 64 位进程里指针的字节数

// ---------- C 类型 ----------

type CType =
  | { kind: 'void' }
  | { kind: 'bool' }                                                  // 头文件里是 typedef char bool，1 字节
  | { kind: 'int'; size: number; signed: boolean; word: boolean }     // word：和指针一样宽的整数(intptr_t)
  | { kind: 'float'; size: number }
  | { kind: 'pointer'; to: CType }
  | { kind: 'record'; name: string }                                  // 结构体或联合体
  | { kind: 'opaque'; name: string }                                  // 头文件里没有定义的类型，只能出现在指针后面
  | { kind: 'array'; of: CType; length: number };

const int = (size: number, signed: boolean, word = false): CType => ({ kind: 'int', size, signed, word });
const BASE: Readonly<Record<string, CType>> = {
  void: { kind: 'void' }, bool: { kind: 'bool' }, char: int(1, true),
  int8_t: int(1, true), uint8_t: int(1, false), int16_t: int(2, true), uint16_t: int(2, false),
  int32_t: int(4, true), uint32_t: int(4, false), int64_t: int(8, true), uint64_t: int(8, false),
  int: int(4, true), intptr_t: int(8, true, true), uintptr_t: int(8, false, true),
  float: { kind: 'float', size: 4 }, double: { kind: 'float', size: 8 },
};

// 类型的写法，报错时用；两个类型写法相同即为同一基本类型
function show(t: CType): string {
  switch (t.kind) {
    case 'void': case 'bool': return t.kind;
    case 'int': return `${t.signed ? 'int' : 'uint'}${t.size * 8}`;
    case 'float': return `float${t.size * 8}`;
    case 'pointer': return `${show(t.to)} *`;
    case 'record': case 'opaque': return t.name;
    case 'array': return `${show(t.of)}[${t.length}]`;
  }
}

// ---------- 头文件 ----------

// typedef A B;
const aliases = new Map<string, string>();
for (const m of code.matchAll(/^typedef\s+([\w ]+?)\s+(\w+)\s*;/gm)) if (m[1] && m[2]) aliases.set(m[2], m[1]);

// 枚举的名字和各个值
const enums = new Set<string>();
const enumValues = new Map<string, number>();
for (const m of code.matchAll(/typedef\s+enum\s+(\w+)\s*\{([^{}]*)\}\s*(\w+)\s*;/g)) {
  if (m[1]) enums.add(m[1]);
  if (m[3]) enums.add(m[3]);
  for (const v of (m[2] ?? '').matchAll(/(\w+)\s*=\s*(-?\d+)/g)) if (v[1]) enumValues.set(v[1], Number(v[2]));
}

// 结构体、联合体、函数表的名字 → 花括号里的内容
const bodies = new Map<string, { union: boolean; body: string }>();
for (const m of code.matchAll(/(?:typedef\s+)?(struct|union)\s*(\w*)\s*\{([^{}]*)\}\s*(\w*)\s*;/g)) {
  const name = m[4] || m[2];
  if (name) bodies.set(name, { union: m[1] === 'union', body: m[3] ?? '' });
}

// 类型的名字 → 类型
function resolve(name: string): CType {
  const base = BASE[name];
  if (base) return base;
  if (enums.has(name)) return int(4, true);
  if (bodies.has(name)) return { kind: 'record', name };
  const alias = aliases.get(name);
  if (alias) return resolve(alias);
  return { kind: 'opaque', name };
}

// 'struct HmdMatrix34_t *'、'const char *'、'EVRInitError' 之类的写法 → 类型
function parseType(text: string): CType {
  const stars = text.split('*').length - 1;
  const name = text.replace(/\*/g, ' ').replace(/\b(const|struct|enum)\b/g, ' ').trim().replace(/\s+/g, ' ');
  let t = resolve(name);
  for (let i = 0; i < stars; i++) t = { kind: 'pointer', to: t };
  assert.ok(stars > 0 || t.kind !== 'opaque', `头文件里没有类型 ${name}`);
  return t;
}

// 一个字段或参数('float m[3][4]'、'char * pchKey') → 名字和类型；多维数组按总长度算
function parseDeclarator(text: string): { name: string; type: CType } {
  const m = /^(.*?)(\w+)\s*((?:\[\d+\]\s*)*)$/.exec(text.trim());
  assert.ok(m?.[1] && m[2], `看不懂的声明：${text}`);
  let type = parseType(m[1]);
  const dims = [...(m[3] ?? '').matchAll(/\[(\d+)\]/g)].map(d => Number(d[1]));
  if (dims.length) type = { kind: 'array', of: type, length: dims.reduce((a, b) => a * b, 1) };
  return { name: m[2], type };
}

interface Field { name: string; type: CType; offset: number }
interface Layout { size: number; align: number; union: boolean; fields: Field[] }

function sizeOf(t: CType): { size: number; align: number } {
  switch (t.kind) {
    case 'bool': return { size: 1, align: 1 };
    case 'int': case 'float': return { size: t.size, align: t.size };
    case 'pointer': return { size: POINTER_BYTES, align: POINTER_BYTES };
    case 'array': {
      const el = sizeOf(t.of);
      return { size: el.size * t.length, align: el.align };
    }
    case 'record': return layout(t.name);
    case 'void': case 'opaque': throw new Error(`${show(t)} 没有大小`);
  }
}

// 结构体或联合体按自然对齐排出来的布局
const layouts = new Map<string, Layout>();
function layout(name: string): Layout {
  const done = layouts.get(name);
  if (done) return done;
  const record = bodies.get(name);
  assert.ok(record, `头文件里没有结构体 ${name}`);
  const fields: Field[] = [];
  let size = 0;
  let align = 1;
  for (const text of record.body.split(';').map(s => s.trim()).filter(Boolean)) {
    const { name: field, type } = parseDeclarator(text);
    const s = sizeOf(type);
    const offset = record.union ? 0 : Math.ceil(size / s.align) * s.align;
    fields.push({ name: field, type, offset });
    size = record.union ? Math.max(size, s.size) : offset + s.size;
    align = Math.max(align, s.align);
  }
  const result: Layout = { size: Math.ceil(size / align) * align, align, union: record.union, fields };
  layouts.set(name, result);
  return result;
}

interface Signature { ret: CType; params: CType[] }

// 括号里的参数表 → 各参数的类型
function parseParams(text: string): CType[] {
  const list = text.trim();
  if (!list || list === 'void') return [];
  return list.split(',').map(p => parseDeclarator(p).type);
}

// 头文件里一个函数的写法：返回类型和括号里的参数表
interface RawSignature { ret: string; params: string }
const signature = (raw: RawSignature): Signature => ({ ret: parseType(raw.ret), params: parseParams(raw.params) });

// 一个接口的函数表：方法名 → 写法，按头文件里的次序
function fnTable(iface: string): Map<string, RawSignature> {
  const table = bodies.get(`VR_${iface}_FnTable`);
  assert.ok(table, `头文件里没有 ${iface} 的函数表`);
  const out = new Map<string, RawSignature>();
  for (const m of table.body.matchAll(/^\s*(.+?)\s*\(OPENVR_FNTABLE_CALLTYPE \*(\w+)\)\((.*)\);\s*$/gm)) {
    if (m[1] && m[2]) out.set(m[2], { ret: m[1], params: m[3] ?? '' });
  }
  return out;
}

// DLL 导出的入口函数(S_API 开头的声明)：名字 → 写法
const entries = new Map<string, RawSignature>();
for (const m of code.matchAll(/^S_API\s+(.+?)\s*\b(VR_\w+)\(\s*(.*?)\s*\);/gm)) {
  if (m[1] && m[2]) entries.set(m[2], { ret: m[1], params: m[3] ?? '' });
}
// openvr_capi.h 未列出的入口按 openvr.h 声明。VR_InitInternal2 返回 32 位无符号的初始化令牌。
entries.set('VR_InitInternal2', { ret: 'uint32_t', params: 'EVRInitError *peError, EVRApplicationType eApplicationType, const char *pStartupInfo' });
entries.set('VR_IsInterfaceVersionValid', { ret: 'bool', params: 'const char *pchInterfaceVersion' });

// ---------- koffi 声明 ----------

const isType = (v: unknown): v is TypeObject => typeof v === 'object' && v !== null && 'primitive' in v && typeof v.primitive === 'string';

// koffi 的类型 → 同一套写法
function fromKoffi(t: TypeObject): CType {
  switch (t.primitive) {
    case 'Void': return { kind: 'void' };
    case 'Bool': return t.size === 1 ? { kind: 'bool' } : int(t.size, false);
    case 'Int8': case 'Int16': case 'Int32': case 'Int64': return int(t.size, true);
    case 'UInt8': case 'UInt16': case 'UInt32': case 'UInt64': return int(t.size, false);
    case 'Float32': case 'Float64': return { kind: 'float', size: t.size };
    case 'String': return { kind: 'pointer', to: int(1, true) };
    case 'Pointer': return { kind: 'pointer', to: t.ref ? fromKoffi(t.ref) : { kind: 'void' } };
    case 'Record': case 'Union': return { kind: 'record', name: t.name };
    case 'Array': {
      assert.ok(t.ref && t.length !== undefined);
      return { kind: 'array', of: fromKoffi(t.ref), length: t.length };
    }
    default: throw new Error(`未预期的 koffi 类型 ${t.primitive}`);
  }
}

// 头文件的类型 h 和 koffi 的类型 k 对不对得上；对不上时返回原因。
// koffi 写 void * 的地方头文件可以是任何指针；头文件是 intptr_t 的地方 koffi 可以写指针；
// 头文件中的联合体，koffi 声明仅需大小和对齐相同
function mismatch(h: CType, k: TypeObject): string | null {
  const kt = fromKoffi(k);
  const wrong = `头文件是 ${show(h)}，这里是 ${show(kt)}`;
  if (h.kind === 'pointer') {
    if (kt.kind !== 'pointer') return wrong;
    if (kt.to.kind === 'void') return null;
    return show(h.to) === show(kt.to) ? null : wrong;
  }
  if (h.kind === 'int' && h.word && kt.kind === 'pointer') return null;
  if (h.kind === 'record' && layout(h.name).union && kt.kind !== 'record') {
    const s = layout(h.name);
    return s.size === k.size && s.align === k.alignment ? null : `${wrong}，大小或对齐不同(${s.size}/${s.align} 和 ${k.size}/${k.alignment})`;
  }
  return show(h) === show(kt) ? null : wrong;
}

// 一条 koffi 声明的各参数和返回值的类型
function typesOf(decl: string): { args: TypeObject[]; result: TypeObject } {
  const info = proto(decl).proto;
  assert.ok(info);
  const list: unknown = info.arguments;
  assert.ok(Array.isArray(list));
  const args = list.map((a: unknown) => {
    const t = typeof a === 'object' && a !== null && 'type' in a ? a.type : a;   // 每项是 { type, direction }
    assert.ok(isType(t));
    return t;
  });
  return { args, result: info.result };
}

// 一条 koffi 声明和头文件里的签名对不上的地方
function protoProblems(decl: string, want: Signature, convention: string): string[] {
  const problems: string[] = [];
  const used = /\b__(?:stdcall|cdecl|fastcall|thiscall)\b/.exec(decl)?.[0] ?? '(没写)';
  if (used !== convention) problems.push(`调用约定应该是 ${convention}，这里是 ${used}`);
  const { args, result } = typesOf(decl);
  if (args.length !== want.params.length) problems.push(`参数个数：头文件 ${want.params.length} 个，这里 ${args.length} 个`);
  else {
    want.params.forEach((h, i) => {
      const k = args[i];
      const why = k ? mismatch(h, k) : '缺参数';
      if (why) problems.push(`第 ${i + 1} 个参数：${why}`);
    });
  }
  const why = mismatch(want.ret, result);
  if (why) problems.push(`返回值：${why}`);
  return problems;
}

// ---------- 核对 ----------

const TABLES = {
  IVRSystem: { version: IVRSystem_VERSION, methods: IVRSystem_METHODS },
  IVROverlay: { version: IVROverlay_VERSION, methods: IVROverlay_METHODS },
  IVRInput: { version: IVRInput_VERSION, methods: IVRInput_METHODS },
  IVRApplications: { version: IVRApplications_VERSION, methods: IVRApplications_METHODS },
  IVRRenderModels: { version: IVRRenderModels_VERSION, methods: IVRRenderModels_METHODS },
  IVRChaperoneSetup: { version: IVRChaperoneSetup_VERSION, methods: IVRChaperoneSetup_METHODS },
  IVRCompositor: { version: IVRCompositor_VERSION, methods: IVRCompositor_METHODS },
} as const;

// 头文件里函数表的调用约定(Windows)
const TABLE_CONVENTION = /#if defined\( _WIN32 \)\s*#define OPENVR_FNTABLE_CALLTYPE (\w+)/.exec(code)?.[1] ?? '';
// 入口函数的声明未写调用约定，即采用 C 的默认约定
const ENTRY_CONVENTION = '__cdecl';

test('头文件：#pragma pack 只在 Linux 和 macOS 的条件里出现', () => {
  const lines = code.split('\n').map(l => l.trim()).filter(Boolean);
  const pushes = lines.flatMap((l, i) => /^#pragma\s+pack\s*\(\s*push/.test(l) ? [i] : []);
  for (const i of pushes) assert.equal(lines[i - 1], '#if defined(__linux__) || defined(__APPLE__)');
  assert.equal(TABLE_CONVENTION, '__stdcall');
});

test('函数表：fntables.ts 的接口版本和方法顺序和头文件一样', () => {
  for (const [iface, t] of Object.entries(TABLES)) {
    assert.equal(new RegExp(`static const char \\* ${iface}_Version = "(\\w+)";`).exec(code)?.[1], t.version, iface);
    assert.deepEqual([...fnTable(iface).keys()], [...t.methods], iface);
  }
});

test('常量：OpenVR SDK 版本和禁用背板的旗标与头文件一致', () => {
  assert.deepEqual(OPENVR_VERSION, ['Major', 'Minor', 'Build'].map(part => Number(new RegExp(`k_nSteamVRVersion${part} = (\\d+);`).exec(code)?.[1])));
  assert.equal(FLAG_NO_BACKSIDE, enumValues.get('VROverlayFlags_NoBackside'));
});

test('常量：设备数上限、头显的设备序号、左右手、退出事件、应用类型、站立空间和原始空间、设备属性号、纹理类型、键已占用的错误码和头文件一样', () => {
  assert.equal(Number(/k_unMaxTrackedDeviceCount = (\d+);/.exec(code)?.[1]), MAX_DEVICES);
  assert.equal(Number(/k_unTrackedDeviceIndex_Hmd = (\d+);/.exec(code)?.[1]), HMD_DEVICE);
  assert.equal(enumValues.get('ETrackedControllerRole_TrackedControllerRole_LeftHand'), ROLE_LEFT);
  assert.equal(enumValues.get('ETrackedControllerRole_TrackedControllerRole_RightHand'), ROLE_RIGHT);
  assert.equal(enumValues.get('EVREventType_VREvent_Quit'), EVENT_QUIT);
  assert.equal(enumValues.get('EVRApplicationType_VRApplication_Overlay'), APP_OVERLAY);
  assert.equal(enumValues.get('EVRApplicationType_VRApplication_Background'), APP_BACKGROUND);
  assert.equal(enumValues.get('EVRInitError_VRInitError_Init_InterfaceNotFound'), INIT_INTERFACE_NOT_FOUND);
  assert.equal(enumValues.get('ETrackingUniverseOrigin_TrackingUniverseStanding'), ORIGIN_STANDING);
  assert.equal(enumValues.get('ETrackingUniverseOrigin_TrackingUniverseRawAndUncalibrated'), ORIGIN_RAW);
  assert.equal(enumValues.get('ETrackedDeviceProperty_Prop_CurrentUniverseId_Uint64'), PROP_UNIVERSE_ID);
  assert.equal(enumValues.get('ETrackedDeviceProperty_Prop_ModelNumber_String'), PROP_MODEL_NUMBER);
  assert.equal(enumValues.get('ETrackedDeviceProperty_Prop_RenderModelName_String'), PROP_RENDER_MODEL);
  assert.equal(enumValues.get('ETrackedDeviceProperty_Prop_DisplayFrequency_Float'), PROP_DISPLAY_FREQUENCY);
  assert.equal(enumValues.get('ETextureType_TextureType_DirectX'), TEXTURE_DIRECTX);
  assert.equal(enumValues.get('EVROverlayError_VROverlayError_KeyInUse'), OVERLAY_KEY_IN_USE);
});

test('常量：左右眼、合成器没有出错的错误码、悬浮窗口应用的最高输入优先级和头文件一样', () => {
  assert.equal(enumValues.get('EVREye_Eye_Left'), EYE_LEFT);
  assert.equal(enumValues.get('EVREye_Eye_Right'), EYE_RIGHT);
  assert.equal(enumValues.get('EVRCompositorError_VRCompositorError_None'), COMPOSITOR_OK);
  assert.equal(Number(/k_nActionSetOverlayGlobalPriorityMax = (\d+);/.exec(code)?.[1]), PRIORITY_BLOCK);
});

test('函数表：能取的接口各自的版本、方法顺序、原型与 fntables.ts 和 PROTOS 中同一接口的一致', () => {
  const pairs = { system: 'IVRSystem', overlay: 'IVROverlay', actions: 'IVRInput', applications: 'IVRApplications', renderModels: 'IVRRenderModels', compositor: 'IVRCompositor', chaperone: 'IVRChaperoneSetup' } as const;
  assert.deepEqual(Object.keys(INTERFACES), Object.keys(pairs));
  for (const [name, iface] of Object.entries(pairs)) {
    const spec = INTERFACES[name as keyof typeof pairs];
    assert.equal(spec.version, TABLES[iface].version, name);
    assert.equal(spec.methods, TABLES[iface].methods, name);
    assert.equal(spec.protos, PROTOS[iface], name);
  }
});

test('入口：后台探测不取表，连接时校验系统接口并声明 SDK 版本，失败时报告原因并释放已建立的连接', t => {
  const calls: unknown[][] = [];
  const system = Buffer.alloc(IVRSystem_METHODS.length * POINTER_BYTES);
  const env = { installed: true, initError: 0, valid: true, sdkError: 0, table: system as Buffer | null, tableError: 0 };
  const version = koffi.register((major: number, minor: number, build: number) => {
    calls.push(['sdk', major, minor, build]);
    return env.sdkError;
  }, koffi.pointer(proto(PROTOS.IVRSystem.SetSDKVersion)));
  t.after(() => koffi.unregister(version));
  system.writeBigUInt64LE(version, IVRSystem_METHODS.indexOf('SetSDKVersion') * POINTER_BYTES);
  const natives: Readonly<Record<string, (...args: never[]) => unknown>> = {
    [ENTRY_PROTOS.VR_IsRuntimeInstalled]: () => env.installed,
    [ENTRY_PROTOS.VR_InitInternal2]: (err: number[], type: number, info: unknown) => {
      calls.push(['init', type, info]);
      err[0] = env.initError;
      return env.initError ? 0 : 1;
    },
    [ENTRY_PROTOS.VR_ShutdownInternal]: () => { calls.push(['shutdown']); },
    [ENTRY_PROTOS.VR_IsInterfaceVersionValid]: (name: string) => {
      calls.push(['valid', name]);
      return env.valid;
    },
    [ENTRY_PROTOS.VR_GetGenericInterface]: (name: string, err: number[]) => {
      calls.push(['get', name]);
      err[0] = env.tableError;
      return env.table;
    },
    [ENTRY_PROTOS.VR_GetVRInitErrorAsSymbol]: (code: number) => {
      calls.push(['symbol', code]);
      return code === 105 ? 'VRInitError_Init_InterfaceNotFound' : code === 121 ? 'VRInitError_Init_NoServerForBackgroundApp' : null;
    },
    [ENTRY_PROTOS.VR_GetVRInitErrorAsEnglishDescription]: (code: number) => {
      calls.push(['description', code]);
      return code === 110 ? 'Installation path could not be located' : null;
    },
  };
  const load = t.mock.method(koffi, 'load', () => ({ func: (decl: string) => natives[decl] ?? assert.fail(`未预期的入口函数 ${decl}`) }));
  const during = (run: () => unknown): [unknown, unknown[][]] => {
    const result = run();
    return [result, calls.splice(0)];
  };
  const background = ['init', enumValues.get('EVRApplicationType_VRApplication_Background'), null];
  const overlay = ['init', enumValues.get('EVRApplicationType_VRApplication_Overlay'), null];

  useOpenVrDll('openvr_api.dll');
  assert.deepEqual(during(runtimeRunning), [true, [background, ['shutdown']]]);
  env.initError = 121;
  assert.deepEqual(during(runtimeRunning), [false, [background]]);
  env.installed = false;
  assert.deepEqual(during(runtimeRunning), [false, []]);

  assert.throws(() => openTables(['system']), /SteamVR 初始化失败 121 \(VRInitError_Init_NoServerForBackgroundApp\)/);
  assert.deepEqual(calls.splice(0), [overlay, ['symbol', 121]]);
  env.initError = 0;
  env.valid = false;
  const check = [overlay, ['valid', IVRSystem_VERSION]];
  assert.throws(() => openTables(['system']), new RegExp(`不支持接口 ${IVRSystem_VERSION}，错误 105 \\(VRInitError_Init_InterfaceNotFound\\)`));
  assert.deepEqual(calls.splice(0), [...check, ['symbol', 105], ['shutdown']]);
  env.valid = true;
  const getSystem = [...check, ['get', `FnTable:${IVRSystem_VERSION}`]];
  const systemCalls = [...getSystem, ['sdk', ...OPENVR_VERSION]];
  const [tables, steps] = during(() => Object.keys(openTables(['system', 'chaperone'])));
  assert.deepEqual([tables, steps], [['system', 'chaperone'], [...systemCalls, ['get', `FnTable:${IVRChaperoneSetup_VERSION}`]]]);
  assert.deepEqual(during(closeOpenVr), [undefined, [['shutdown']]]);
  env.sdkError = 110;
  assert.throws(() => openTables(['system', 'overlay']), /OpenVR SDK 版本失败 110 \(Installation path could not be located\)/);
  assert.deepEqual(calls.splice(0), [...systemCalls, ['symbol', 110], ['description', 110], ['shutdown']]);
  env.sdkError = 0;
  env.tableError = 109;
  assert.throws(() => openTables(['system']), new RegExp(`无法获取 ${IVRSystem_VERSION}，错误 109$`));
  assert.deepEqual(calls.splice(0), [...getSystem, ['symbol', 109], ['description', 109], ['shutdown']]);
  env.tableError = 0;
  env.table = null;
  assert.throws(() => openTables(['system']), new RegExp(`无法获取 ${IVRSystem_VERSION}，错误 105 \\(VRInitError_Init_InterfaceNotFound\\)`));
  assert.deepEqual(calls.splice(0), [...getSystem, ['symbol', 105], ['shutdown']]);
  assert.deepEqual(load.mock.calls.map(c => c.arguments), [['openvr_api.dll']]);
});

// 运行时用到的全部结构体：structs.ts 导出的、各原型引用的，和它们成员里的
const STRUCTS = (() => {
  const found = new Set<string>();
  const visit = (type: TypeObject): void => {
    if (type.ref) visit(type.ref);
    if (!type.members || found.has(type.name)) return;
    found.add(type.name);
    for (const m of Object.values(type.members)) visit(m.type);
  };
  for (const value of Object.values(structs)) if (isType(value)) visit(value);
  for (const decl of [...Object.values(PROTOS).flatMap(group => Object.values<string>(group)), ...Object.values(ENTRY_PROTOS)]) {
    const { args, result } = typesOf(decl);
    for (const type of [...args, result]) visit(type);
  }
  return [...found];
})();

test('结构体：用到的都找得到', () => {
  assert.equal(STRUCTS.length, 15);
  for (const name of STRUCTS) assert.ok(bodies.has(name), `头文件里没有 ${name}`);
});

for (const name of STRUCTS) {
  test(`结构体 ${name}：大小、对齐、字段和头文件一样`, () => {
    const k = koffi.type(name);
    const h = layout(name);
    assert.equal(h.union, false);
    assert.deepEqual({ size: k.size, align: k.alignment }, { size: h.size, align: h.align });
    const members = Object.values(k.members ?? {});
    assert.deepEqual(members.map(m => `${m.name} @${m.offset}`), h.fields.map(f => `${f.name} @${f.offset}`));
    const problems = h.fields.flatMap((f, i) => {
      const m = members[i];
      const why = m ? mismatch(f.type, m.type) ?? (sizeOf(f.type).size === m.type.size ? null : `大小 ${sizeOf(f.type).size} 和 ${m.type.size}`) : '缺字段';
      return why ? [`${f.name}：${why}`] : [];
    });
    assert.deepEqual(problems, []);
  });
}

test('原型：带调用约定的声明都在 protos.ts 的 PROTOS 和 ENTRY_PROTOS 里，结构体、入口、函数表、眼睛图像的文件里没有', () => {
  const convention = /\b__(?:stdcall|cdecl|fastcall|thiscall)\b/g;
  const listed = Object.values(PROTOS).flatMap(group => Object.values<string>(group)).length + Object.keys(ENTRY_PROTOS).length;
  assert.equal(read('../src/xr/native/protos.ts').match(convention)?.length, listed);
  for (const file of ['structs.ts', 'entry.ts', 'table.ts', 'eye.ts']) assert.equal(read(`../src/xr/native/${file}`).match(convention), null, file);
});

for (const [iface, group] of Object.entries(PROTOS)) {
  const table = fnTable(iface);
  for (const [method, decl] of Object.entries<string>(group)) {
    test(`原型 ${iface}.${method}：参数和返回值和头文件一样`, () => {
      const want = table.get(method);
      assert.ok(want, `头文件的函数表里没有 ${method}`);
      assert.deepEqual(protoProblems(decl, signature(want), TABLE_CONVENTION), []);
    });
  }
}

for (const [name, decl] of Object.entries<string>(ENTRY_PROTOS)) {
  test(`入口函数 ${name}：名字、参数和返回值和头文件一样`, () => {
    assert.equal(/(\w+)\s*\(/.exec(decl)?.[1], name);   // 声明中的名称与 DLL 的导出名一致
    const want = entries.get(name);
    assert.ok(want, `头文件里没有 ${name}`);
    assert.deepEqual(protoProblems(decl, signature(want), ENTRY_CONVENTION), []);
  });
}

// ---------- 常量(运行时的事件、空间配置) ----------

test('常量：空间配置变化的事件、追踪正常、生效的配置和头文件一样', () => {
  assert.equal(enumValues.get('EVREventType_VREvent_ChaperoneRoomSetupCommitted'), EVENT_ROOM_SETUP);
  assert.equal(enumValues.get('EVREventType_VREvent_StandingZeroPoseReset'), EVENT_STANDING_RESET);
  assert.equal(enumValues.get('ETrackingResult_TrackingResult_Running_OK'), TRACKING_OK);
  assert.equal(enumValues.get('EChaperoneConfigFile_Live'), CONFIG_LIVE);
});

// ---------- 原生实现(src/xr/native.ts、eye.ts)接在假函数表上 ----------

type Fake = (...args: unknown[]) => unknown;
const size = (name: string): number => layout(name).size;
const POSE: Mat34 = [1, 0, 0, 0.5, 0, 1, 0, 1.5, 0, 0, 1, -2];
const UNIT: Mat34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

// 记录调用的假函数表(七个接口都有)：「接口.方法名」和参数记下来，返回 answers 里定的值(定的是函数时调用它，可写入输出参数)；没定的返回 0
function recorded(): { tables: Tables; answers: Map<string, unknown>; taken(): unknown[][] } {
  const calls: { name: string; args: unknown[] }[] = [];
  const answers = new Map<string, unknown>();
  const table = (iface: string): { fn<A extends unknown[], R>(method: string): (...args: A) => R } => ({
    fn: <A extends unknown[], R>(method: string) => (...args: A): R => {
      const name = `${iface}.${method}`;
      calls.push({ name, args });
      const answer = answers.get(name);
      return (typeof answer === 'function' ? (answer as Fake)(...args) : answer ?? 0) as R;
    },
  });
  const tables: Tables = {
    system: table('IVRSystem'), overlay: table('IVROverlay'), actions: table('IVRInput'),
    applications: table('IVRApplications'), renderModels: table('IVRRenderModels'), compositor: table('IVRCompositor'),
    chaperone: table('IVRChaperoneSetup'),
  };
  return { tables, answers, taken: () => calls.splice(0).map(c => [c.name, ...c.args]) };
}

// 记下 koffi.alloc 分出、还没有用 koffi.free 释放的指针；释放没分出过的或释放两次时报错
function heldMemory(t: TestContext): Set<unknown> {
  const held = new Set<unknown>();
  const { alloc, free } = koffi;
  t.mock.method(koffi, 'alloc', (...args: Parameters<typeof koffi.alloc>): unknown => {
    const p: unknown = alloc(...args);
    held.add(p);
    return p;
  });
  t.mock.method(koffi, 'free', (p: unknown): void => {
    assert.ok(held.delete(p), '释放了没有分配着的指针');
    free(p);
  });
  return held;
}

// 一个设备的姿态，按 TrackedDevicePose_t 写进缓冲
const rawPose = (tracking: number, connected = true) => ({
  mDeviceToAbsoluteTracking: { m: POSE }, vVelocity: { v: [0, 0, 0] }, vAngularVelocity: { v: [0, 0, 0] }, eTrackingResult: tracking, bPoseIsValid: true, bDeviceIsConnected: connected,
});

test('结构体里的 float 数组：从内存读出的是普通数组，矩阵的收窄保持数值', () => {
  const pose = Buffer.alloc(size('TrackedDevicePose_t'));
  koffi.encode(pose, 'TrackedDevicePose_t', rawPose(TRACKING_OK));
  const { mDeviceToAbsoluteTracking: mat } = koffi.decode(pose, 'TrackedDevicePose_t') as RawPose;
  assert.deepEqual(mat, { m: POSE });
  assert.deepEqual(matrixOf(mat), POSE);
  const quad = Buffer.alloc(size('HmdQuad_t'));
  const corners = [0, 1, 2, 3].map(i => ({ v: [i, 0.5, -i] }));
  koffi.encode(quad, 'HmdQuad_t', { vCorners: corners });
  assert.deepEqual((koffi.decode(quad, 'HmdQuad_t') as { vCorners: unknown }).vCorners, corners);
});

test('姿态的缓冲：首次取姿态时分配，断开时释放，之后不再读它、不再取姿态；重复断开只结束一次', t => {
  const held = heldMemory(t);
  const { tables, answers, taken } = recorded();
  let closed = 0;
  const vr = new NativeVr(tables, () => { closed++; });
  answers.set('IVRSystem.GetDeviceToAbsoluteTrackingPose', (origin: unknown, _predict: unknown, buf: unknown, count: unknown) => {
    assert.deepEqual([origin, count], [ORIGIN_RAW, MAX_DEVICES]);
    koffi.encode(buf, 3 * size('TrackedDevicePose_t'), 'TrackedDevicePose_t', rawPose(TRACKING_OK));
  });
  assert.equal(held.size, 0);
  const pose = vr.poses('raw');
  assert.deepEqual([pose(3).valid, [...pose(3).mat]], [true, POSE]);
  assert.equal(vr.poses('raw')(3).valid, true);
  assert.equal(held.size, 1);
  vr.shutdown();
  vr.shutdown();
  assert.deepEqual([held.size, closed], [0, 1]);
  taken();
  assert.equal(pose(3).valid, false);
  assert.equal(vr.poses('raw')(3).valid, false);
  assert.deepEqual(taken(), []);
});

test('包装：按给的空间一次取满全部设备的姿态，追踪不正常、没连着的无效；悬浮窗口按给的空间放；动作集的优先级原样交给 SteamVR', () => {
  const { tables, answers, taken } = recorded();
  const vr = new NativeVr(tables, () => {});
  const step = size('TrackedDevicePose_t');
  answers.set('IVRSystem.GetDeviceToAbsoluteTrackingPose', (_origin: unknown, _predict: unknown, buf: unknown) => {
    koffi.encode(buf, 0, 'TrackedDevicePose_t', rawPose(TRACKING_OK));
    koffi.encode(buf, 2 * step, 'TrackedDevicePose_t', rawPose(TRACKING_OK, false));
    koffi.encode(buf, 4 * step, 'TrackedDevicePose_t', rawPose(201));
  });
  for (const [origin, code] of [['standing', ORIGIN_STANDING], ['raw', ORIGIN_RAW]] as const) {
    const pose = vr.poses(origin);
    const calls = taken();
    assert.equal(calls.length, 1);
    assert.deepEqual([calls[0]?.[0], calls[0]?.[1], calls[0]?.[2], calls[0]?.[4]], ['IVRSystem.GetDeviceToAbsoluteTrackingPose', code, 0, MAX_DEVICES]);
    assert.deepEqual([pose(HMD_DEVICE).valid, [...pose(HMD_DEVICE).mat]], [true, POSE]);
    assert.deepEqual([pose(1).valid, pose(2).valid, pose(4).valid], [false, false, false]);
    assert.deepEqual([pose(-1), pose(MAX_DEVICES)], [{ valid: false, mat: UNIT }, { valid: false, mat: UNIT }]);
  }

  vr.place(77, 'raw', POSE);
  vr.place(77, 'standing', UNIT);
  assert.deepEqual(taken(), [
    ['IVROverlay.SetOverlayTransformAbsolute', 77, ORIGIN_RAW, { m: POSE }],
    ['IVROverlay.SetOverlayTransformAbsolute', 77, ORIGIN_STANDING, { m: UNIT }],
  ]);

  vr.activate([{ set: 5, priority: PRIORITY_BLOCK }]);
  assert.deepEqual(taken(), [[
    'IVRInput.UpdateActionState', [{ ulActionSet: 5, ulRestrictedToDevice: 0, ulSecondaryActionSet: 0, unPadding: 0, nPriority: 0x01ffffff }], size('VRActiveActionSet_t'), 1,
  ]]);
  vr.activate([]);
  assert.deepEqual(taken(), [['IVRInput.UpdateActionState', null, size('VRActiveActionSet_t'), 0]]);
  // 同时激活两个动作集：原生函数按结构体的大小依次读取各项
  vr.activate([{ set: 5, priority: PRIORITY_BLOCK }, { set: 6, priority: 0 }]);
  const [call] = taken();
  const seen: unknown[] = [];
  const type = proto(PROTOS.IVRInput.UpdateActionState);
  const callback = koffi.register((sets: unknown, bytes: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const s = koffi.decode(sets, i * bytes, 'VRActiveActionSet_t') as Record<string, number>;
      seen.push([s['ulActionSet'], s['nPriority']]);
    }
    return 0;
  }, koffi.pointer(type));
  koffi.call(callback, type, call?.[1], call?.[2], call?.[3]);
  koffi.unregister(callback);
  assert.deepEqual(seen, [[5, PRIORITY_BLOCK], [6, 0]]);

  // 事件照取，退出事件也只是其中一个类型
  const queue = [EVENT_QUIT, 1700];
  answers.set('IVRSystem.PollNextEvent', (ev: Record<string, unknown>) => {
    const type = queue.shift();
    if (type === undefined) return false;
    ev['eventType'] = type;
    return true;
  });
  assert.deepEqual(vr.events(), [EVENT_QUIT, 1700]);
  assert.deepEqual(taken().map(c => [c[0], c[2]]), Array.from({ length: 3 }, () => ['IVRSystem.PollNextEvent', size('VREvent_t')]));

  // 键已被占用时找到它、先藏起来再用；别的错误抛出
  answers.set('IVROverlay.CreateOverlay', (_key: unknown, _name: unknown, out: unknown[]) => {
    out[0] = 9;
    return 0;
  });
  assert.equal(vr.overlay('app:mark', 'Mark'), 9);
  answers.set('IVROverlay.CreateOverlay', OVERLAY_KEY_IN_USE);
  answers.set('IVROverlay.FindOverlay', (_key: unknown, out: unknown[]) => {
    out[0] = 12;
    return 0;
  });
  assert.equal(vr.overlay('app:mark', 'Mark'), 12);
  answers.set('IVROverlay.CreateOverlay', 3);
  assert.throws(() => vr.overlay('app:mark', 'Mark'), /创建悬浮窗口 app:mark 失败 3/);
  assert.deepEqual(taken().map(c => [c[0], c[1]]), [
    ['IVROverlay.CreateOverlay', 'app:mark'], ['IVROverlay.CreateOverlay', 'app:mark'], ['IVROverlay.FindOverlay', 'app:mark'], ['IVROverlay.HideOverlay', 12],
    ['IVROverlay.CreateOverlay', 'app:mark'],
  ]);
});

test('原生背板：启用时清除 NoBackside，关闭时设置该旗标并返回错误码', () => {
  const { tables, answers, taken } = recorded();
  const vr = new NativeVr(tables, () => {});
  assert.equal(vr.setBackside(9, true), 0);
  answers.set('IVROverlay.SetOverlayFlag', 10);
  assert.equal(vr.setBackside(9, false), 10);
  assert.deepEqual(taken(), [
    ['IVROverlay.SetOverlayFlag', 9, FLAG_NO_BACKSIDE, false],
    ['IVROverlay.SetOverlayFlag', 9, FLAG_NO_BACKSIDE, true],
  ]);
});

test('安全边界：各个角按 HmdQuad_t 的布局写、照样读回；读写完、返回假、出错时都释放内存', t => {
  const held = heldMemory(t);
  const floats = size('HmdQuad_t') / 4;
  const walls: Quad[] = [0, 100].map((b): Quad => [[b + 1, b + 2, b + 3], [b + 4, b + 5, b + 6], [b + 7, b + 8, b + 9], [b + 10, b + 11, b + 12]]);
  let stored: number[] = [];
  let readable = true;
  let broken = false;
  const given: unknown[] = [];
  const { tables, answers } = recorded();
  answers.set('IVRChaperoneSetup.SetWorkingCollisionBoundsInfo', (buf: unknown, count: unknown) => {
    if (broken) throw new Error('断了');
    given.push([buf === null, count]);
    stored = buf === null ? [] : [...koffi.decode(buf, koffi.array('float', Number(count) * floats)) as Iterable<number>];
  });
  answers.set('IVRChaperoneSetup.GetWorkingCollisionBoundsInfo', (buf: unknown, count: number[]) => {
    count[0] = stored.length / floats;
    if (buf === null) return false;                    // 只问有几面
    if (readable) koffi.encode(buf, koffi.array('float', stored.length), stored);
    return readable;
  });
  const vr = new NativeVr(tables, () => {});
  const idle = held.size;

  vr.setBounds(walls);
  assert.deepEqual(stored, walls.flat(2));
  assert.equal(held.size, idle);
  assert.deepEqual(vr.bounds(), walls);
  assert.equal(held.size, idle);

  readable = false;
  assert.deepEqual(vr.bounds(), []);
  assert.equal(held.size, idle);

  broken = true;
  assert.throws(() => vr.setBounds(walls), /断了/);
  assert.equal(held.size, idle);

  broken = false;
  vr.setBounds([]);
  assert.deepEqual(given, [[false, 2], [true, 0]]);
  assert.deepEqual(vr.bounds(), []);
  assert.equal(held.size, idle);
});

test('包装：眼睛的视锥是 GetProjectionRaw 给的四个值，原样不换符号', () => {
  const { tables, answers, taken } = recorded();
  const eyes = new EyeSource(tables);
  answers.set('IVRSystem.GetProjectionRaw', (eye: unknown, left: number[], right: number[], top: number[], bottom: number[]) => {
    left[0] = eye === EYE_RIGHT ? -0.9 : -1.2;
    right[0] = eye === EYE_RIGHT ? 1.2 : 0.9;
    top[0] = -1.1;
    bottom[0] = 1.05;
  });
  assert.deepEqual(eyes.frustum(EYE_RIGHT), { left: -0.9, right: 1.2, top: -1.1, bottom: 1.05 });
  assert.deepEqual(eyes.frustum(EYE_LEFT), { left: -1.2, right: 0.9, top: -1.1, bottom: 1.05 });
  assert.deepEqual(taken(), [
    ['IVRSystem.GetProjectionRaw', 1, [-0.9], [1.2], [-1.1], [1.05]],
    ['IVRSystem.GetProjectionRaw', 0, [-1.2], [0.9], [-1.1], [1.05]],
  ]);
});

test('包装：眼睛相对头显的变换取自 GetEyeToHeadTransform，不是刚体变换时抛出', () => {
  const { tables, answers, taken } = recorded();
  const eyes = new EyeSource(tables);
  const offset: Mat34 = [1, 0, 0, 0.032, 0, 1, 0, 0, 0, 0, 1, -0.015];
  answers.set('IVRSystem.GetEyeToHeadTransform', { m: offset });
  near(eyes.eyeToHead(EYE_RIGHT), offset);
  assert.deepEqual(taken().map(c => [c[0], c[1]]), [['IVRSystem.GetEyeToHeadTransform', 1]]);
  answers.set('IVRSystem.GetEyeToHeadTransform', { m: Array<number>(12).fill(0) });
  assert.throws(() => eyes.eyeToHead(EYE_LEFT), /眼睛 0 相对头显的变换不是刚体变换/);
  answers.set('IVRSystem.GetEyeToHeadTransform', null);
  assert.throws(() => eyes.eyeToHead(EYE_LEFT), /不是刚体变换/);
});

test('包装：眼睛的图像向合成器要、用完还给它；错误码不是 0 或没给出视图时抛出带错误码的 MirrorError', () => {
  const { tables, answers, taken } = recorded();
  const eyes = new EyeSource(tables);
  const device = { device: true };
  const view = { view: true };
  answers.set('IVRCompositor.GetMirrorTextureD3D11', (_eye: unknown, _device: unknown, out: unknown[]) => {
    out[0] = view;
    return COMPOSITOR_OK;
  });
  assert.equal(eyes.mirror(EYE_RIGHT, device), view);
  eyes.releaseMirror(view);
  const calls = taken();
  assert.deepEqual(calls, [['IVRCompositor.GetMirrorTextureD3D11', 1, device, [view]], ['IVRCompositor.ReleaseMirrorTextureD3D11', view]]);
  assert.equal(calls[0]?.[2], device);
  assert.equal(calls[1]?.[1], view);

  const failed = (run: () => unknown): MirrorError => {
    try {
      run();
    } catch (e) {
      assert.ok(e instanceof MirrorError);
      return e;
    }
    throw new Error('没有抛出');
  };
  answers.set('IVRCompositor.GetMirrorTextureD3D11', enumValues.get('EVRCompositorError_VRCompositorError_SharedTexturesNotSupported'));
  const refused = failed(() => eyes.mirror(EYE_LEFT, device));
  assert.equal(refused.code, 106);
  assert.match(refused.message, /取眼睛图像失败 106/);
  // 错误码是 0 却没给出视图
  answers.set('IVRCompositor.GetMirrorTextureD3D11', COMPOSITOR_OK);
  assert.equal(failed(() => eyes.mirror(EYE_LEFT, device)).code, 0);
  // 获取失败时无需释放
  assert.deepEqual(taken().map(c => c[0]), ['IVRCompositor.GetMirrorTextureD3D11', 'IVRCompositor.GetMirrorTextureD3D11']);
});

test('动作：按 InputDigitalActionData_t、InputAnalogActionData_t 的大小取；没激活、出错时没绑定；64 位的按键标识换成这次连接里的小编号，低位不同的分得开', () => {
  const { tables, answers, taken } = recorded();
  const vr = new NativeVr(tables, () => {});
  const near = 0x2000000000000001n;                  // 只差最低位的两个标识，转成 number 会变成同一个
  const far = 0x2000000000000002n;
  let digital: Record<string, unknown> = {};
  let code = 0;
  answers.set('IVRInput.GetDigitalActionData', (_a: unknown, out: Record<string, unknown>) => { Object.assign(out, digital); return code; });
  answers.set('IVRInput.GetAnalogActionData', (_a: unknown, out: Record<string, unknown>) => { Object.assign(out, { bActive: true, activeOrigin: far, x: 0.5, y: -0.25 }); return 0; });

  digital = { bActive: true, activeOrigin: near, bState: true, bChanged: false };
  const a = vr.digital(5, 9);
  digital = { bActive: true, activeOrigin: far, bState: false, bChanged: true };
  const b = vr.digital(5, 9);
  const c = vr.analog(6, 9);
  assert.deepEqual([a, b, c], [
    { bound: true, down: true, changed: false, origin: 1 },
    { bound: true, down: false, changed: true, origin: 2 },
    { bound: true, x: 0.5, y: -0.25, origin: 2 },
  ]);
  const sizes = taken().map(call => [call[0], call[3]]);
  assert.deepEqual(sizes, [
    ['IVRInput.GetDigitalActionData', size('InputDigitalActionData_t')],
    ['IVRInput.GetDigitalActionData', size('InputDigitalActionData_t')],
    ['IVRInput.GetAnalogActionData', size('InputAnalogActionData_t')],
  ]);

  digital = { bActive: false, activeOrigin: near, bState: true, bChanged: true };
  assert.deepEqual(vr.digital(5, 9), { bound: false, down: false, changed: false, origin: 0 });
  digital = { bActive: true, activeOrigin: 0n, bState: true, bChanged: false };
  assert.equal(vr.digital(5, 9).origin, 0);
  code = 3;
  assert.deepEqual(vr.digital(5, 9), { bound: false, down: false, changed: false, origin: 0 });
});
