// 拿 vendor/openvr/openvr_capi.h 核对 components/_shared/openvr/ 里手写的 koffi 声明(structs.ts 的结构体和常量、protos.ts 的函数原型)：
// 每个结构体的大小、对齐、字段(名字、偏移、类型)，每条函数原型的调用约定、参数个数、各参数和返回值的基本类型，
// 以及 fntables.ts 里的方法顺序。按 64 位 Windows 的布局算(头文件里的 #pragma pack 只对 Linux 和 macOS 生效)。

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import koffi, { type TypeObject } from 'koffi';
import { OpenVR, type SpaceMemory, type VrTables } from '../components/steamvr/src/openvr.ts';
import { OpenVrBase } from '../components/_shared/openvr/base.ts';
import { EyeSource, MirrorError } from '../components/_shared/openvr/eye.ts';
import {
  APP_BACKGROUND, APP_OVERLAY, COMPOSITOR_OK, EVENT_QUIT, EYE_LEFT, EYE_RIGHT, HMD_DEVICE, MAX_DEVICES, ORIGIN_RAW, ORIGIN_STANDING, OVERLAY_KEY_IN_USE, PRIORITY_BLOCK,
  PROP_DISPLAY_FREQUENCY, PROP_MODEL_NUMBER, PROP_RENDER_MODEL, PROP_UNIVERSE_ID, ROLE_LEFT, ROLE_RIGHT, TEXTURE_DIRECTX,
} from '../components/_shared/openvr/structs.ts';
import { ENTRY_PROTOS, INTERFACES, PROTOS, type Tables } from '../components/_shared/openvr/protos.ts';
import { invert, mul, type Mat34 } from '../components/_shared/openvr/mat.ts';
import {
  IVRApplications_METHODS, IVRApplications_VERSION, IVRInput_METHODS, IVRInput_VERSION, IVROverlay_METHODS, IVROverlay_VERSION,
  IVRRenderModels_METHODS, IVRRenderModels_VERSION, IVRSystem_METHODS, IVRSystem_VERSION, IVRChaperoneSetup_METHODS, IVRChaperoneSetup_VERSION,
  IVRCompositor_METHODS, IVRCompositor_VERSION,
} from '../components/_shared/openvr/fntables.ts';
import * as SPACE from '../components/playspace/src/vr.ts';
import type { Quad } from '../components/playspace/src/space.ts';
import { proto } from '../components/_shared/ffi.ts';

const read = (file: string): string => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// 不含注释的头文件
const code = read('../vendor/openvr/openvr_capi.h').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const structSource = read('../components/_shared/openvr/structs.ts');   // 结构体和常量
const protoSource = read('../components/_shared/openvr/protos.ts');     // 函数原型
const entrySource = read('../components/_shared/openvr/entry.ts');      // DLL 入口
const wrapSource = read('../components/steamvr/src/openvr.ts');         // 显示方的包装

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

// 一条 koffi 声明和头文件里的签名对不上的地方
function protoProblems(decl: string, want: Signature, convention: string): string[] {
  const problems: string[] = [];
  const used = /\b__(?:stdcall|cdecl|fastcall|thiscall)\b/.exec(decl)?.[0] ?? '(没写)';
  if (used !== convention) problems.push(`调用约定应该是 ${convention}，这里是 ${used}`);
  const info = proto(decl).proto;
  assert.ok(info);
  const list: unknown = info.arguments;
  assert.ok(Array.isArray(list));
  const args = list.map((a: unknown) => {
    const t = typeof a === 'object' && a !== null && 'type' in a ? a.type : a;   // 每项是 { type, direction }
    assert.ok(isType(t));
    return t;
  });
  if (args.length !== want.params.length) problems.push(`参数个数：头文件 ${want.params.length} 个，这里 ${args.length} 个`);
  else {
    want.params.forEach((h, i) => {
      const k = args[i];
      const why = k ? mismatch(h, k) : '缺参数';
      if (why) problems.push(`第 ${i + 1} 个参数：${why}`);
    });
  }
  const why = mismatch(want.ret, info.result);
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
// 头文件没有声明 VR_InitInternal2：它是 VR_InitInternal 在最后多一个启动信息字符串(const char *)
const INIT2: RawSignature | null = (() => {
  const init = entries.get('VR_InitInternal');
  return init ? { ret: init.ret, params: `${init.params}, const char *pStartupInfo` } : null;
})();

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

test('常量：设备数上限、头显的设备序号、左右手、退出事件、应用类型、站立空间和原始空间、设备属性号、纹理类型、键已占用的错误码和头文件一样', () => {
  assert.equal(Number(/k_unMaxTrackedDeviceCount = (\d+);/.exec(code)?.[1]), MAX_DEVICES);
  assert.equal(Number(/k_unTrackedDeviceIndex_Hmd = (\d+);/.exec(code)?.[1]), HMD_DEVICE);
  assert.equal(enumValues.get('ETrackedControllerRole_TrackedControllerRole_LeftHand'), ROLE_LEFT);
  assert.equal(enumValues.get('ETrackedControllerRole_TrackedControllerRole_RightHand'), ROLE_RIGHT);
  assert.equal(enumValues.get('EVREventType_VREvent_Quit'), EVENT_QUIT);
  assert.equal(enumValues.get('EVRApplicationType_VRApplication_Overlay'), APP_OVERLAY);
  assert.equal(enumValues.get('EVRApplicationType_VRApplication_Background'), APP_BACKGROUND);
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
  const pairs = { system: 'IVRSystem', overlay: 'IVROverlay', input: 'IVRInput', applications: 'IVRApplications', renderModels: 'IVRRenderModels', compositor: 'IVRCompositor' } as const;
  assert.deepEqual(Object.keys(INTERFACES), Object.keys(pairs));
  for (const [name, iface] of Object.entries(pairs)) {
    const spec = INTERFACES[name as keyof typeof pairs];
    assert.equal(spec.version, TABLES[iface].version, name);
    assert.equal(spec.methods, TABLES[iface].methods, name);
    assert.equal(spec.protos, PROTOS[iface], name);
  }
});

test('常量：连接时以悬浮窗口应用的类型初始化，探测时以后台应用的类型初始化', () => {
  assert.match(entrySource, /export function openTables<[\s\S]{0,200}?\binit\(err, APP_OVERLAY, null\);/);
  assert.match(entrySource, /export function runtimeRunning\(\): boolean \{[\s\S]{0,160}?\binit\(err, APP_BACKGROUND, null\);/);
  assert.equal(entrySource.match(/\binit\(err, /g)?.length, 2);
});

test('接线：连接时的选项交给 OpenVR 的构造函数，会话把连接方式收到的选项原样给 OpenVR.connect；检测到 SteamVR 未运行时清除保存的基准', () => {
  assert.match(wrapSource, /static connect\(options: ConnectOptions\): OpenVR \{\n    const tables = openTables\(\['system', 'overlay', 'input', 'applications', 'renderModels'\]\);\n    try \{\n      return new OpenVR\(tables, options\);\n    \} catch \(e\) \{\n      closeOpenVr\(\);\n      throw e;\n    \}\n/);
  assert.match(read('../components/steamvr/src/session.ts'), /\n  connect: options => OpenVR\.connect\(options\),\n/);
  assert.match(wrapSource, /export function steamVrRunning\(\): boolean \{\n  if \(runtimeRunning\(\)\) return true;\n  forget\(SPACE\);\n  return false;\n\}/);
});

// structs.ts 里用 struct('名字', …) 定义的全部结构体
const STRUCTS = [...new Set([...structSource.matchAll(/\bstruct\('(\w+)'/g)].map(m => m[1] ?? ''))];

test('结构体：structs.ts 里定义的都找得到', () => {
  assert.ok(STRUCTS.length >= 12, `只找到 ${STRUCTS.length} 个`);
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

test('原型：带调用约定的声明都在 protos.ts 的 PROTOS 和 ENTRY_PROTOS 里，结构体、入口、包装的文件里没有', () => {
  const convention = /\b__(?:stdcall|cdecl|fastcall|thiscall)\b/g;
  const listed = Object.values(PROTOS).flatMap(group => Object.values<string>(group)).length + Object.keys(ENTRY_PROTOS).length;
  assert.equal(protoSource.match(convention)?.length, listed);
  const others = [structSource, entrySource, wrapSource, read('../components/_shared/openvr/base.ts'), read('../components/_shared/openvr/eye.ts')];
  for (const text of others) assert.equal(text.match(convention), null);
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
    const want = name === 'VR_InitInternal2' ? INIT2 : entries.get(name);
    assert.ok(want, `头文件里没有 ${name}`);
    assert.deepEqual(protoProblems(decl, signature(want), ENTRY_CONVENTION), []);
  });
}

// ---------- 游玩空间组件(components/playspace/src/vr.ts) ----------

const spaceSource = read('../components/playspace/src/vr.ts');
// 它定义的结构体里，上面没核对过的
const SPACE_STRUCTS = [...new Set([...spaceSource.matchAll(/\bstruct\('(\w+)'/g)].map(m => m[1] ?? ''))];

test('游玩空间：结构体都找得到，入口函数的声明和 protos.ts 的一样', () => {
  for (const name of SPACE_STRUCTS) assert.ok(bodies.has(name), `头文件里没有 ${name}`);
  assert.deepEqual(SPACE.ENTRY_PROTOS, ENTRY_PROTOS);
});

// koffi 的命名类型整个进程只有一份，重名时用的是上面 structs.ts、protos.ts 的；重名的写法要一样，才算核对过
test('游玩空间：和 structs.ts、protos.ts 重名的结构体、原型写法相同', () => {
  const definition = (source: string, name: string): string => (source.split(`struct('${name}', {`)[1]?.split('});')[0] ?? '').replace(/\s+/g, '').replace(/,$/, '');
  const both = SPACE_STRUCTS.filter(n => STRUCTS.includes(n));
  assert.ok(both.length > 0);
  for (const name of both) {
    assert.ok(definition(spaceSource, name), name);
    assert.equal(definition(spaceSource, name), definition(structSource, name), name);
  }
  const named = (groups: Record<string, Record<string, string>>): Map<string, string> => new Map(Object.values(groups).flatMap(g => Object.values(g)).map(d => [/(\w+)\s*\(/.exec(d)?.[1] ?? '', d]));
  const shared = named(PROTOS);
  for (const [name, decl] of named(SPACE.PROTOS)) if (shared.has(name)) assert.equal(decl, shared.get(name));
});

for (const name of SPACE_STRUCTS.filter(n => !STRUCTS.includes(n))) {
  test(`游玩空间：结构体 ${name} 的大小、对齐、字段和头文件一样`, () => {
    const k = koffi.type(name);
    const h = layout(name);
    assert.deepEqual({ size: k.size, align: k.alignment }, { size: h.size, align: h.align });
    const members = Object.values(k.members ?? {});
    assert.deepEqual(members.map(m => `${m.name} @${m.offset}`), h.fields.map(f => `${f.name} @${f.offset}`));
    const problems = h.fields.flatMap((f, i) => {
      const m = members[i];
      const why = m ? mismatch(f.type, m.type) : '缺字段';
      return why ? [`${f.name}：${why}`] : [];
    });
    assert.deepEqual(problems, []);
  });
}

test('游玩空间：常量和头文件一样', () => {
  assert.equal(Number(/k_unMaxTrackedDeviceCount = (\d+);/.exec(code)?.[1]), SPACE.MAX_DEVICES);
  assert.equal(Number(/k_unTrackedDeviceIndex_Hmd = (\d+);/.exec(code)?.[1]), SPACE.HMD_DEVICE);
  assert.equal(enumValues.get('ETrackedControllerRole_TrackedControllerRole_LeftHand'), SPACE.ROLE_LEFT);
  assert.equal(enumValues.get('ETrackedControllerRole_TrackedControllerRole_RightHand'), SPACE.ROLE_RIGHT);
  assert.equal(enumValues.get('EVREventType_VREvent_Quit'), SPACE.EVENT_QUIT);
  assert.equal(enumValues.get('EVREventType_VREvent_ChaperoneUniverseHasChanged'), SPACE.EVENT_UNIVERSE_CHANGED);
  assert.equal(enumValues.get('EVREventType_VREvent_ChaperoneRoomSetupCommitted'), SPACE.EVENT_ROOM_SETUP);
  assert.equal(enumValues.get('EVREventType_VREvent_StandingZeroPoseReset'), SPACE.EVENT_STANDING_RESET);
  assert.equal(enumValues.get('EVRApplicationType_VRApplication_Overlay'), SPACE.APP_OVERLAY);
  assert.equal(enumValues.get('EVRApplicationType_VRApplication_Background'), SPACE.APP_BACKGROUND);
  assert.equal(enumValues.get('ETrackingUniverseOrigin_TrackingUniverseRawAndUncalibrated'), SPACE.ORIGIN_RAW);
  assert.equal(enumValues.get('ETrackedDeviceProperty_Prop_CurrentUniverseId_Uint64'), SPACE.PROP_UNIVERSE_ID);
  assert.equal(enumValues.get('ETrackingResult_TrackingResult_Running_OK'), SPACE.TRACKING_OK);
  assert.equal(enumValues.get('EChaperoneConfigFile_Live'), SPACE.CONFIG_LIVE);
});

test('游玩空间：带调用约定的声明都在 PROTOS 和 ENTRY_PROTOS 里', () => {
  const listed = Object.values(SPACE.PROTOS).flatMap(group => Object.values<string>(group)).length + Object.keys(SPACE.ENTRY_PROTOS).length;
  assert.equal(spaceSource.match(/\b__(?:stdcall|cdecl|fastcall|thiscall)\b/g)?.length, listed);
});

for (const [iface, group] of Object.entries(SPACE.PROTOS)) {
  const table = fnTable(iface);
  for (const [method, decl] of Object.entries<string>(group)) {
    test(`游玩空间：原型 ${iface}.${method} 的参数和返回值和头文件一样`, () => {
      const want = table.get(method);
      assert.ok(want, `头文件的函数表里没有 ${method}`);
      assert.deepEqual(protoProblems(decl, signature(want), TABLE_CONVENTION), []);
    });
  }
}

// 游玩空间的包装接在假函数表上：记录调用的方法名，按 answers 返回结果，未指定的返回 0
function spaceVr(answers: Record<string, (...args: unknown[]) => unknown>, close: () => void = () => {}): { vr: SPACE.OpenVrSpace; calls: string[] } {
  const calls: string[] = [];
  const table = {
    fn: <A extends unknown[], R>(method: string) => (...args: A): R => {
      calls.push(method);
      return (answers[method]?.(...args) ?? 0) as R;
    },
  };
  return { vr: new SPACE.OpenVrSpace({ system: table, input: table, applications: table, chaperone: table }, close), calls };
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

test('游玩空间：安全边界的各个角按 HmdQuad_t 的布局写、照样读回；读写完、返回假、出错时都释放内存', t => {
  const held = heldMemory(t);
  const step = layout('HmdQuad_t').size;
  const floats = step / 4;
  const walls: Quad[] = [0, 100].map(b => [[b + 1, b + 2, b + 3], [b + 4, b + 5, b + 6], [b + 7, b + 8, b + 9], [b + 10, b + 11, b + 12]]);
  let stored: number[] = [];
  let readable = true;
  let broken = false;
  const given: unknown[] = [];
  const { vr } = spaceVr({
    SetWorkingCollisionBoundsInfo: (buf, count) => {
      if (broken) throw new Error('断了');
      given.push([buf === null, count]);
      stored = buf === null ? [] : [...koffi.decode(buf, koffi.array('float', Number(count) * floats)) as Iterable<number>];
    },
    GetWorkingCollisionBoundsInfo: (buf, count) => {
      (count as number[])[0] = stored.length / floats;
      if (buf === null) return false;                    // 只问有几面
      if (readable) koffi.encode(buf, koffi.array('float', stored.length), stored);
      return readable;
    },
  });
  const idle = held.size;                                // 姿态的缓冲一直留着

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

test('游玩空间：断开时释放姿态的缓冲，之后不再读它、不再取姿态', t => {
  const held = heldMemory(t);
  const step = size('TrackedDevicePose_t');
  let closed = 0;
  const { vr, calls } = spaceVr({
    GetDeviceToAbsoluteTrackingPose: (origin, _predict, buf, count) => {
      assert.deepEqual([origin, count], [SPACE.ORIGIN_RAW, MAX_DEVICES]);
      koffi.encode(buf, 3 * step, 'TrackedDevicePose_t', {
        mDeviceToAbsoluteTracking: { m: POSE }, vVelocity: { v: [0, 0, 0] }, vAngularVelocity: { v: [0, 0, 0] }, eTrackingResult: SPACE.TRACKING_OK, bPoseIsValid: true, bDeviceIsConnected: true,
      });
    },
  }, () => { closed++; });
  assert.equal(held.size, 1);
  const pose = vr.poses();
  assert.deepEqual(pose(3), { valid: true, mat: POSE });
  vr.shutdown();
  assert.deepEqual([held.size, closed], [0, 1]);
  calls.length = 0;
  assert.equal(pose(3).valid, false);
  assert.equal(vr.poses()(3).valid, false);
  assert.deepEqual(calls, []);
});

// ---------- 包装方法 ----------

type Fake = (...args: unknown[]) => unknown;

// 记录调用的假函数表：fn(方法名) 给出的函数把「接口.方法名」和参数记下来，返回 answers 中为该方法指定的值
// (指定的是函数时调用它，可写入输出参数)；未指定的返回 0。follow：面板空间跟随游玩空间；kept：基准的保存位置，
// 'module' 表示未传入，使用 openvr.ts 模块内保存的基准；logs 是记下的日志
function wrapped(follow = false, kept: SpaceMemory | 'module' = { id: 0n, base: null }): { vr: OpenVR; answers: Map<string, unknown>; taken(): unknown[][]; logs: string[] } {
  const calls: { name: string; args: unknown[] }[] = [];
  const logs: string[] = [];
  const answers = new Map<string, unknown>();
  const table = (iface: string): { fn<A extends unknown[], R>(method: string): (...args: A) => R } => ({
    fn: <A extends unknown[], R>(method: string) => (...args: A): R => {
      const name = `${iface}.${method}`;
      calls.push({ name, args });
      const answer = answers.get(name);
      return (typeof answer === 'function' ? (answer as Fake)(...args) : answer ?? 0) as R;
    },
  });
  const tables: VrTables = {
    system: table('IVRSystem'), overlay: table('IVROverlay'), input: table('IVRInput'),
    applications: table('IVRApplications'), renderModels: table('IVRRenderModels'),
  };
  // 取走到这时为止的调用，写成 [名字, ...参数]
  const taken = (): unknown[][] => calls.splice(0).map(c => [c.name, ...c.args]);
  const log = (text: string, level?: string): void => { logs.push(level ? `${level}: ${text}` : text); };
  const vr = new OpenVR(tables, kept === 'module' ? { follow, log } : { follow, kept, log });
  return { vr, answers, taken, logs };
}

const size = (name: string): number => layout(name).size;
const STANDING = enumValues.get('ETrackingUniverseOrigin_TrackingUniverseStanding');
const DIRECTX = enumValues.get('ETextureType_TextureType_DirectX');
const POSE: Mat34 = [1, 0, 0, 0.5, 0, 1, 0, 1.5, 0, 0, 1, -2];
const UNIT: Mat34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

test('包装：悬浮窗口的每个方法调的是函数表里对应的那一项，参数照头文件的次序', () => {
  const { vr, answers, taken } = wrapped();
  answers.set('IVROverlay.CreateOverlay', (_key: unknown, _name: unknown, out: unknown[]) => {
    out[0] = 77;
    return 0;
  });
  assert.equal(vr.overlay('app:panel', 'Panel'), 77);
  assert.deepEqual(taken(), [['IVROverlay.CreateOverlay', 'app:panel', 'Panel', [77]]]);
  // 别的错误码：抛出，不去找
  answers.set('IVROverlay.CreateOverlay', 21);
  assert.throws(() => vr.overlay('app:panel', 'Panel'), /创建悬浮窗口 app:panel 失败 21/);
  assert.deepEqual(taken().map(c => c[0]), ['IVROverlay.CreateOverlay']);
  // 键已被占用：查找已有的悬浮窗口并复用，复用前将其隐藏
  answers.set('IVROverlay.CreateOverlay', enumValues.get('EVROverlayError_VROverlayError_KeyInUse'));
  answers.set('IVROverlay.FindOverlay', (_key: unknown, out: unknown[]) => {
    out[0] = 88;
    return 0;
  });
  assert.equal(vr.overlay('app:panel', 'Panel'), 88);
  assert.deepEqual(taken(), [['IVROverlay.CreateOverlay', 'app:panel', 'Panel', [88]], ['IVROverlay.FindOverlay', 'app:panel', [88]], ['IVROverlay.HideOverlay', 88]]);
  // 键占着却找不到：抛出建的时候的错误码
  answers.set('IVROverlay.FindOverlay', enumValues.get('EVROverlayError_VROverlayError_UnknownOverlay'));
  assert.throws(() => vr.overlay('app:panel', 'Panel'), /创建悬浮窗口 app:panel 失败 17/);
  taken();
  // 键被其他程序占用(本次连接未创建过该键)：抛出错误，不查找也不操作该悬浮窗口
  answers.set('IVROverlay.FindOverlay', (_key: unknown, out: unknown[]) => {
    out[0] = 99;
    return 0;
  });
  assert.throws(() => vr.overlay('app:other', 'Other'), /创建悬浮窗口 app:other 失败 17/);
  assert.deepEqual(taken().map(c => c[0]), ['IVROverlay.CreateOverlay']);
  // 销毁失败的键仍视为本程序占用，可以接管；销毁成功后该键再被占用即属于其他程序
  answers.set('IVROverlay.DestroyOverlay', 10);
  vr.destroy(88);
  assert.equal(vr.overlay('app:panel', 'Panel'), 99);
  answers.delete('IVROverlay.DestroyOverlay');
  vr.destroy(99);
  taken();
  assert.throws(() => vr.overlay('app:panel', 'Panel'), /创建悬浮窗口 app:panel 失败 17/);
  assert.deepEqual(taken().map(c => c[0]), ['IVROverlay.CreateOverlay']);

  assert.deepEqual([vr.show(77), vr.hide(77)], [true, true]);
  vr.destroy(77);
  vr.setWidth(77, 0.8);
  vr.setSortOrder(77, 10);
  vr.setPremultiplied(77);
  const pixels = new Uint8Array(2 * 3 * 4);
  assert.equal(vr.setPixels(77, pixels, 2, 3), 0);
  const texture = {};
  vr.setTexture(77, texture);
  vr.setBounds(77, 0.25, 0.5, 0.75, 1);
  vr.place(77, POSE);
  vr.placeOn(77, 3, POSE);
  assert.deepEqual(taken(), [
    ['IVROverlay.ShowOverlay', 77], ['IVROverlay.HideOverlay', 77], ['IVROverlay.DestroyOverlay', 77],
    ['IVROverlay.SetOverlayWidthInMeters', 77, 0.8], ['IVROverlay.SetOverlaySortOrder', 77, 10],
    ['IVROverlay.SetOverlayFlag', 77, enumValues.get('VROverlayFlags_IsPremultiplied'), true], ['IVROverlay.SetOverlayRaw', 77, pixels, 2, 3, 4],
    ['IVROverlay.SetOverlayTexture', 77, { handle: texture, eType: DIRECTX, eColorSpace: enumValues.get('EColorSpace_ColorSpace_Auto') }],
    ['IVROverlay.SetOverlayTextureBounds', 77, { uMin: 0.25, vMin: 0.5, uMax: 0.75, vMax: 1 }],
    ['IVROverlay.SetOverlayTransformAbsolute', 77, STANDING, { m: POSE }],
    ['IVROverlay.SetOverlayTransformTrackedDeviceRelative', 77, 3, { m: POSE }],
  ]);

  // 返回非 0 的错误码：显示、隐藏算没成功，贴图把错误码交回去
  answers.set('IVROverlay.ShowOverlay', 10);
  answers.set('IVROverlay.HideOverlay', 10);
  answers.set('IVROverlay.SetOverlayRaw', 24);
  assert.deepEqual([vr.show(77), vr.hide(77), vr.setPixels(77, pixels, 2, 3)], [false, false, 24]);
  assert.deepEqual(taken().map(c => c[0]), ['IVROverlay.ShowOverlay', 'IVROverlay.HideOverlay', 'IVROverlay.SetOverlayRaw']);

  assert.equal(vr.intersect(77, [0, 1, 0], [0, 0, -1]), null);
  assert.deepEqual(taken(), [['IVROverlay.ComputeOverlayIntersection', 77, { vSource: { v: [0, 1, 0] }, vDirection: { v: [0, 0, -1] }, eOrigin: STANDING }, {}]]);
  answers.set('IVROverlay.ComputeOverlayIntersection', (_h: unknown, _params: unknown, r: Record<string, unknown>) => {
    r['vUVs'] = { v: [0.25, 0.75] };
    r['vPoint'] = { v: [1, 2, 3] };
    return true;
  });
  assert.deepEqual(vr.intersect(77, [0, 1, 0], [0, 0, -1]), { u: 0.25, v: 0.75, point: [1, 2, 3] });
});

test('包装：输入的每个方法调的是函数表里对应的那一项；更新动作集、读数字动作传的是各自结构体的大小', () => {
  const { vr, answers, taken } = wrapped();
  assert.equal(vr.setManifest('C:/actions.json'), 0);
  const handle = (value: number) => (_name: unknown, out: unknown[]): number => {
    out[0] = value;
    return 0;
  };
  answers.set('IVRInput.GetActionSetHandle', handle(1));
  answers.set('IVRInput.GetActionHandle', handle(2));
  answers.set('IVRInput.GetInputSourceHandle', handle(3));
  assert.deepEqual([vr.handle('set', '/actions/main'), vr.handle('action', '/actions/main/in/Grab'), vr.handle('source', '/user/hand/left')], [1, 2, 3]);
  assert.deepEqual(taken(), [
    ['IVRInput.SetActionManifestPath', 'C:/actions.json'],
    ['IVRInput.GetActionSetHandle', '/actions/main', [1]], ['IVRInput.GetActionHandle', '/actions/main/in/Grab', [2]], ['IVRInput.GetInputSourceHandle', '/user/hand/left', [3]],
  ]);
  answers.set('IVRInput.GetActionHandle', 9);
  assert.throws(() => vr.handle('action', '/x'), /获取 [/]x 句柄失败 9/);
  taken();

  vr.activate(1, 0x01ffffff);
  assert.deepEqual(taken(), [[
    'IVRInput.UpdateActionState', { ulActionSet: 1, ulRestrictedToDevice: 0, ulSecondaryActionSet: 0, unPadding: 0, nPriority: 0x01ffffff }, size('VRActiveActionSet_t'), 1,
  ]]);

  // 读不出(返回错误码)、动作没激活时都算没按
  answers.set('IVRInput.GetDigitalActionData', 7);
  assert.deepEqual(vr.button(2, 3), { down: false, changed: false });
  assert.deepEqual(taken(), [['IVRInput.GetDigitalActionData', 2, {}, size('InputDigitalActionData_t'), 3]]);
  const digital = (data: Record<string, unknown>) => (_action: unknown, d: Record<string, unknown>): number => {
    Object.assign(d, data);
    return 0;
  };
  answers.set('IVRInput.GetDigitalActionData', digital({ bActive: false, bState: true, bChanged: true }));
  assert.deepEqual(vr.button(2, 3), { down: false, changed: false });
  answers.set('IVRInput.GetDigitalActionData', digital({ bActive: true, bState: true, bChanged: false }));
  assert.deepEqual(vr.button(2, 3), { down: true, changed: false });
  answers.set('IVRInput.GetDigitalActionData', digital({ bActive: true, bState: false, bChanged: true }));
  assert.deepEqual(vr.button(2, 3), { down: false, changed: true });
  taken();

  // 二维动作：读取失败或未激活时为 (0, 0)
  answers.set('IVRInput.GetAnalogActionData', 7);
  assert.deepEqual(vr.vector(2, 3), { x: 0, y: 0 });
  assert.deepEqual(taken(), [['IVRInput.GetAnalogActionData', 2, {}, size('InputAnalogActionData_t'), 3]]);
  answers.set('IVRInput.GetAnalogActionData', digital({ bActive: false, x: 0.5, y: 0.5 }));
  assert.deepEqual(vr.vector(2, 3), { x: 0, y: 0 });
  answers.set('IVRInput.GetAnalogActionData', digital({ bActive: true, x: 0.5, y: -0.25, z: 0 }));
  assert.deepEqual(vr.vector(2, 3), { x: 0.5, y: -0.25 });
  taken();
  vr.pulse(2, 3, 0.08, 0.6);
  assert.deepEqual(taken(), [['IVRInput.TriggerHapticVibrationAction', 2, 0, 0.08, 160, 0.6, 3]]);
  answers.set('IVROverlay.IsDashboardVisible', true);
  assert.equal(vr.dashboard(), true);
  assert.deepEqual(taken(), [['IVROverlay.IsDashboardVisible']]);
  answers.set('IVRInput.OpenBindingUI', 5);
  assert.equal(vr.openBindings('app', 2), 5);
  assert.deepEqual(taken(), [['IVRInput.OpenBindingUI', 'app', 2, 0, true]]);
});

test('包装：姿态按站立空间一次取满全部设备，按结构体的大小逐个读；事件传 VREvent_t 的大小，一帧最多取 64 个', () => {
  const { vr, answers, taken } = wrapped();
  const raw = { mDeviceToAbsoluteTracking: { m: POSE }, vVelocity: { v: [0, 0, 0] }, vAngularVelocity: { v: [0, 0, 0] }, eTrackingResult: 200 };
  const step = size('TrackedDevicePose_t');
  answers.set('IVRSystem.GetDeviceToAbsoluteTrackingPose', (_origin: unknown, _predict: unknown, buf: unknown) => {
    // 3 号有效且连着，4 号有效但没连着，5 号连着但姿态无效；最后一个(63 号)有效
    koffi.encode(buf, 3 * step, 'TrackedDevicePose_t', { ...raw, bPoseIsValid: true, bDeviceIsConnected: true });
    koffi.encode(buf, 4 * step, 'TrackedDevicePose_t', { ...raw, bPoseIsValid: true, bDeviceIsConnected: false });
    koffi.encode(buf, 5 * step, 'TrackedDevicePose_t', { ...raw, bPoseIsValid: false, bDeviceIsConnected: true });
    koffi.encode(buf, (MAX_DEVICES - 1) * step, 'TrackedDevicePose_t', { ...raw, bPoseIsValid: true, bDeviceIsConnected: true });
  });
  const pose = vr.poses();
  const [call] = taken();
  assert.deepEqual([call?.[0], call?.[1], call?.[2], call?.[4]], ['IVRSystem.GetDeviceToAbsoluteTrackingPose', STANDING, 0, MAX_DEVICES]);
  assert.deepEqual([pose(3).valid, [...pose(3).mat]], [true, POSE]);   // koffi 读出的矩阵是 Float32Array
  assert.deepEqual([pose(4).valid, pose(5).valid, pose(2).valid, pose(MAX_DEVICES - 1).valid], [false, false, false, true]);
  // 序号在范围外的不读缓冲
  assert.deepEqual([pose(-1), pose(MAX_DEVICES)], [{ valid: false, mat: UNIT }, { valid: false, mat: UNIT }]);

  const queue = [700, 1700, 0];
  answers.set('IVRSystem.PollNextEvent', (ev: Record<string, unknown>) => {
    const type = queue.shift();
    if (type === undefined) return false;
    ev['eventType'] = type;
    return true;
  });
  assert.deepEqual(vr.events(), [700, 1700, 0]);
  const polls = taken();
  assert.equal(polls.length, 4);
  for (const p of polls) assert.deepEqual([p[0], p[2]], ['IVRSystem.PollNextEvent', size('VREvent_t')]);
  answers.set('IVRSystem.PollNextEvent', true);
  assert.equal(vr.events().length, 64);
  taken();

  answers.set('IVRSystem.GetTrackedDeviceIndexForControllerRole', 5);
  assert.equal(vr.roleIndex(ROLE_LEFT), 5);
  assert.deepEqual(taken(), [['IVRSystem.GetTrackedDeviceIndexForControllerRole', ROLE_LEFT]]);
});

test('包装：刷新率、显卡、指尖用的属性号和纹理类型；读不到刷新率时是 90 Hz', () => {
  const { vr, answers, taken } = wrapped();
  const frequency = enumValues.get('ETrackedDeviceProperty_Prop_DisplayFrequency_Float');
  answers.set('IVRSystem.GetFloatTrackedDeviceProperty', 120);
  assert.equal(vr.refreshRate(), 120);
  assert.deepEqual(taken(), [['IVRSystem.GetFloatTrackedDeviceProperty', 0, frequency, [0]]]);
  answers.set('IVRSystem.GetFloatTrackedDeviceProperty', 0);
  assert.equal(vr.refreshRate(), 90);
  answers.set('IVRSystem.GetFloatTrackedDeviceProperty', (_dev: unknown, _prop: unknown, err: unknown[]) => {
    err[0] = 1;
    return 120;
  });
  assert.equal(vr.refreshRate(), 90);
  taken();

  answers.set('IVRSystem.GetOutputDevice', (out: unknown[]) => { out[0] = 0x1234n; });
  assert.equal(vr.outputLuid(), 0x1234n);
  assert.deepEqual(taken(), [['IVRSystem.GetOutputDevice', [0x1234n], DIRECTX, null]]);

  // 指尖：读设备的模型名(返回的长度含结尾的 0)，再取这个模型的 tip 组件
  const model = 'vr_controller';
  answers.set('IVRSystem.GetStringTrackedDeviceProperty', (_dev: unknown, _prop: unknown, buf: Buffer) => {
    buf.write(model);
    return model.length + 1;
  });
  assert.deepEqual(vr.tip(2, 9), { model, mat: null });
  const [nameCall, componentCall] = taken();
  assert.deepEqual([nameCall?.[0], nameCall?.[1], nameCall?.[2], nameCall?.[4], nameCall?.[5]], [
    'IVRSystem.GetStringTrackedDeviceProperty', 2, enumValues.get('ETrackedDeviceProperty_Prop_RenderModelName_String'), 1024, [0],
  ]);
  assert.equal((nameCall?.[3] as Buffer).length, 1024);
  assert.deepEqual(componentCall, ['IVRRenderModels.GetComponentStateForDevicePath', model, 'tip', 9, { bScrollWheelVisible: false }, {}]);
  answers.set('IVRRenderModels.GetComponentStateForDevicePath', (_m: unknown, _c: unknown, _d: unknown, _mode: unknown, out: Record<string, unknown>) => {
    out['mTrackingToComponentLocal'] = { m: POSE };
    return true;
  });
  assert.deepEqual(vr.tip(2, 9), { model, mat: POSE });
  // 读不到模型名时不取组件
  answers.set('IVRSystem.GetStringTrackedDeviceProperty', 0);
  taken();
  assert.deepEqual(vr.tip(2, 9), { model: '', mat: null });
  assert.deepEqual(taken().map(c => c[0]), ['IVRSystem.GetStringTrackedDeviceProperty']);
});

test('包装：应用没登记过时登记清单并设为随 SteamVR 启动；登记过的不动，登记失败不设自动启动', () => {
  const { vr, answers, taken } = wrapped();
  vr.register('C:/app.vrmanifest', 'yanuo.app');
  assert.deepEqual(taken(), [
    ['IVRApplications.IsApplicationInstalled', 'yanuo.app'], ['IVRApplications.AddApplicationManifest', 'C:/app.vrmanifest', false],
    ['IVRApplications.SetApplicationAutoLaunch', 'yanuo.app', true],
  ]);
  answers.set('IVRApplications.AddApplicationManifest', 107);
  vr.register('C:/app.vrmanifest', 'yanuo.app');
  assert.deepEqual(taken().map(c => c[0]), ['IVRApplications.IsApplicationInstalled', 'IVRApplications.AddApplicationManifest']);
  answers.set('IVRApplications.IsApplicationInstalled', true);
  vr.register('C:/app.vrmanifest', 'yanuo.app');
  assert.deepEqual(taken().map(c => c[0]), ['IVRApplications.IsApplicationInstalled']);
});

// ---------- 跟着游玩空间 ----------

const RAW = enumValues.get('ETrackingUniverseOrigin_TrackingUniverseRawAndUncalibrated');
const UNIVERSE = enumValues.get('ETrackedDeviceProperty_Prop_CurrentUniverseId_Uint64');
// 原始空间 → 站立空间：绕 Y 轴转 90°，再平移
const SHIFT: Mat34 = [0, 0, 1, 1, 0, 1, 0, 0.5, -1, 0, 0, -2];
const HEAD_RAW: Mat34 = [1, 0, 0, 0.2, 0, 1, 0, 1.6, 0, 0, 1, 0.3];
const HAND_RAW: Mat34 = [0, 0, -1, -0.3, 0, 1, 0, 1.1, 1, 0, 0, -0.4];
const SPOT: Mat34 = [1, 0, 0, 0.1, 0, 1, 0, 1.2, 0, 0, 1, -0.7];

// 假的追踪：各设备在原始空间里的姿态，原始空间到站立空间的变换，头显的追踪空间编号
interface Scene {
  devices: Record<number, Mat34>;      // 设备序号 → 原始空间里的姿态
  lost: Set<number>;                   // 姿态无效(矩阵留着)的设备
  gone: Set<number>;                   // 姿态有效但没连着的设备
  blind: Set<number | undefined>;      // 按这些原点取时所有设备的姿态都无效
  shift: Mat34;                        // 原始空间 → 站立空间
  given: unknown;                      // SteamVR 给的原始空间到站立空间的变换
  universe: number | bigint;           // 头显的追踪空间编号
  universeError: number;               // 读编号的错误码
}

function scene(answers: Map<string, unknown>): Scene {
  const sc: Scene = { devices: { 0: HEAD_RAW, 3: HAND_RAW, 5: HAND_RAW }, lost: new Set([5]), gone: new Set(), blind: new Set(), shift: SHIFT, given: { m: new Float32Array(SHIFT) }, universe: 7, universeError: 0 };
  const step = size('TrackedDevicePose_t');
  answers.set('IVRSystem.GetDeviceToAbsoluteTrackingPose', (origin: unknown, _predict: unknown, buf: unknown, count: unknown) => {
    for (const [key, raw] of Object.entries(sc.devices)) {
      const index = Number(key);
      if (index >= Number(count)) continue;
      koffi.encode(buf, index * step, 'TrackedDevicePose_t', {
        mDeviceToAbsoluteTracking: { m: origin === STANDING ? mul(sc.shift, raw) : raw }, vVelocity: { v: [0, 0, 0] }, vAngularVelocity: { v: [0, 0, 0] }, eTrackingResult: 200,
        bPoseIsValid: !sc.lost.has(index) && !sc.blind.has(origin as number), bDeviceIsConnected: !sc.gone.has(index),
      });
    }
  });
  answers.set('IVRSystem.GetRawZeroPoseToStandingAbsoluteTrackingPose', () => sc.given);
  answers.set('IVRSystem.GetUint64TrackedDeviceProperty', (_dev: unknown, _prop: unknown, err: unknown[]) => {
    err[0] = sc.universeError;
    return sc.universe;
  });
  return sc;
}

// 调用写成短的一行：取姿态「poses 原点 个数」，放悬浮窗口「place 句柄 原点」，读属性「prop 设备 属性号」，别的只留方法名
const brief = (calls: unknown[][]): string[] => calls.map(c => {
  if (c[0] === 'IVRSystem.GetDeviceToAbsoluteTrackingPose') return `poses ${String(c[1])} ${String(c[4])}`;
  if (c[0] === 'IVROverlay.SetOverlayTransformAbsolute') return `place ${String(c[1])} ${String(c[2])}`;
  if (c[0] === 'IVRSystem.GetUint64TrackedDeviceProperty') return `prop ${String(c[1])} ${String(c[2])}`;
  return String(c[0]).split('.')[1] ?? '';
});

// 两个矩阵(或向量)各项相差不到 1e-5
function near(actual: ArrayLike<number>, expected: ArrayLike<number>): void {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) assert.ok(Math.abs((actual[i] ?? NaN) - (expected[i] ?? NaN)) < 1e-5, `第 ${i} 项：${String(actual[i])} 和 ${String(expected[i])}`);
}

// 最近一次放悬浮窗口 h 时交给 SteamVR 的原点和矩阵
function sent(calls: unknown[][], h: number): { origin: unknown; m: Mat34 } {
  const call = calls.findLast(c => c[0] === 'IVROverlay.SetOverlayTransformAbsolute' && c[1] === h);
  assert.ok(call, `没有放过 ${h}`);
  return { origin: call[2], m: (call[3] as { m: Mat34 }).m };
}

// PollNextEvent 的假答案：只给一个 type 类型的事件
function once(type: number): (ev: Record<string, unknown>) => boolean {
  let left = 1;
  return ev => {
    if (left-- <= 0) return false;
    ev['eventType'] = type;
    return true;
  };
}

test('跟着游玩空间关着：姿态、位置、求交都按站立空间，不读原始空间到站立空间的变换和追踪空间编号', () => {
  const { vr, answers, taken, logs } = wrapped(false);
  scene(answers);
  const pose = vr.poses();
  near(pose(3).mat, mul(SHIFT, HAND_RAW));
  vr.place(77, SPOT);
  vr.intersect(77, [0, 1, 0], [0, 0, -1]);
  vr.events();
  vr.poses();
  assert.deepEqual(brief(taken()), [`poses ${STANDING} 64`, `place 77 ${STANDING}`, 'ComputeOverlayIntersection', 'PollNextEvent', `poses ${STANDING} 64`]);
  assert.deepEqual(logs, []);
});

test('跟着游玩空间：头显的姿态无效时还按站立空间；在头显姿态有效的帧确定基准，之后按原始空间获取姿态并乘以基准，已放置的悬浮窗口按原始空间重新放置', () => {
  const { vr, answers, taken, logs } = wrapped(true);
  const sc = scene(answers);
  sc.lost.add(0);
  let pose = vr.poses();
  near(pose(3).mat, mul(SHIFT, HAND_RAW));
  vr.place(77, UNIT);
  vr.place(77, SPOT);
  vr.place(78, SPOT);
  vr.placeOn(78, 3, SPOT);
  vr.place(79, SPOT);
  vr.destroy(79);
  vr.place(80, UNIT);
  assert.deepEqual(brief(taken()), [
    `poses ${STANDING} 64`, `place 77 ${STANDING}`, `place 77 ${STANDING}`, `place 78 ${STANDING}`, 'SetOverlayTransformTrackedDeviceRelative',
    `place 79 ${STANDING}`, 'DestroyOverlay', `place 80 ${STANDING}`,
  ]);
  // 头显姿态有效但未连接：不计入，暂不确定基准
  sc.lost.delete(0);
  sc.gone.add(0);
  vr.poses();
  assert.deepEqual(brief(taken()), [`poses ${STANDING} 64`]);

  sc.gone.delete(0);
  pose = vr.poses();
  const calls = taken();
  // 取站立空间的姿态 → 追踪空间编号 → 头显在原始空间里的姿态 → SteamVR 给的变换 →
  // 记着的悬浮窗口各照最近一次的位置重新放(跟着设备的 78、销毁了的 79 不在里面) → 取原始空间的姿态
  assert.deepEqual(brief(calls), [
    `poses ${STANDING} 64`, `prop 0 ${UNIVERSE}`, `poses ${RAW} 1`, 'GetRawZeroPoseToStandingAbsoluteTrackingPose', `place 77 ${RAW}`, `place 80 ${RAW}`, `poses ${RAW} 64`,
  ]);
  near(sent(calls, 77).m, mul(invert(SHIFT), SPOT));
  near(sent(calls, 80).m, invert(SHIFT));
  near(pose(0).mat, mul(SHIFT, HEAD_RAW));
  near(pose(3).mat, mul(SHIFT, HAND_RAW));
  assert.deepEqual([pose(0).valid, pose(3).valid, pose(5).valid], [true, true, false]);
  near(pose(5).mat, mul(SHIFT, HAND_RAW));                                    // 姿态无效的设备留着的矩阵也换到面板空间里
  assert.deepEqual([pose(-1), pose(MAX_DEVICES)], [{ valid: false, mat: UNIT }, { valid: false, mat: UNIT }]);
  assert.deepEqual(logs, ['vr: play space origin from chaperone, universe 7, shifted 0.00 m']);

  // 游玩空间被挪动(原始空间到站立空间的变换变了)：不再读那个变换，面板空间里的姿态不变，悬浮窗口不用重新放
  sc.shift = [0, 0, 1, 1, 0, 1, 0, -0.5, -1, 0, 0, -2];
  sc.given = { m: new Float32Array(sc.shift) };
  pose = vr.poses();
  near(pose(3).mat, mul(SHIFT, HAND_RAW));
  assert.deepEqual(brief(taken()), [`poses ${RAW} 64`, `prop 0 ${UNIVERSE}`]);
  // 面板放在一个设备的姿态上：交给 SteamVR 的是那个设备在原始空间里的姿态
  vr.place(77, pose(3).mat);
  const placed = sent(taken(), 77);
  assert.equal(placed.origin, RAW);
  near(placed.m, HAND_RAW);
});

test('跟着游玩空间：SteamVR 给的变换不是刚体变换时，用头显在两个空间里的姿态算基准；两者均不可用时不确定基准，仅记录一次日志', () => {
  const zero = new Float32Array(12);
  const scaled = SHIFT.map((v, i) => (i % 4 === 3 ? v : v * 2));
  const mirrored = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0];
  for (const given of [0, null, {}, { m: zero }, { m: scaled }, { m: mirrored }, { m: [1, 0, 0, 0] }, { m: SHIFT.map((v, i) => (i === 3 ? NaN : v)) }]) {
    const { vr, answers, taken, logs } = wrapped(true);
    const sc = scene(answers);
    sc.given = given;
    const pose = vr.poses();
    near(pose(3).mat, mul(SHIFT, HAND_RAW));
    vr.place(77, SPOT);
    near(sent(taken(), 77).m, mul(invert(SHIFT), SPOT));
    assert.deepEqual(logs, ['vr: play space origin from head pose, universe 7, shifted 0.00 m']);
  }

  const { vr, answers, taken, logs } = wrapped(true);
  const sc = scene(answers);
  sc.given = 0;
  sc.blind.add(RAW);
  for (let i = 0; i < 3; i++) near(vr.poses()(3).mat, mul(SHIFT, HAND_RAW));
  vr.place(77, SPOT);
  assert.deepEqual(sent(taken(), 77), { origin: STANDING, m: SPOT });
  assert.deepEqual(logs, ['warn: vr: cannot read the play space origin, panels stay in the standing space']);
  // 之后可获取时确定基准，并重新放置已放置的悬浮窗口
  sc.blind.clear();
  vr.poses();
  near(sent(taken(), 77).m, mul(invert(SHIFT), SPOT));
  assert.equal(logs.length, 2);
});

test('跟着游玩空间：确定基准时游玩空间正在移动、SteamVR 提供的变换未包含该移动时，日志记录头显的偏差', () => {
  const { vr, answers, logs } = wrapped(true);
  const sc = scene(answers);
  sc.shift = [0, 0, 1, 1, 0, 1, 0, 1.25, -1, 0, 0, -2];   // 比给的变换高 0.75 米
  near(vr.poses()(3).mat, mul(SHIFT, HAND_RAW));
  assert.deepEqual(logs, ['vr: play space origin from chaperone, universe 7, shifted 0.75 m']);
});

test('跟着游玩空间：求交时射线换到原始空间里问，交点用射线和距离算；基准未确定时按站立空间查询', () => {
  const { vr, answers, taken } = wrapped(true);
  const sc = scene(answers);
  sc.lost.add(0);
  vr.poses();
  taken();
  assert.equal(vr.intersect(77, [0, 1, 0], [0, 0, -1]), null);
  assert.deepEqual(taken(), [['IVROverlay.ComputeOverlayIntersection', 77, { vSource: { v: [0, 1, 0] }, vDirection: { v: [0, 0, -1] }, eOrigin: STANDING }, {}]]);

  sc.lost.delete(0);
  vr.poses();
  taken();
  assert.equal(vr.intersect(77, [0, 1, 0], [0, 0, -1]), null);
  answers.set('IVROverlay.ComputeOverlayIntersection', (_h: unknown, _params: unknown, r: Record<string, unknown>) => {
    r['vUVs'] = { v: [0.25, 0.75] };
    r['vPoint'] = { v: [9, 9, 9] };
    r['fDistance'] = 0.7;
    return true;
  });
  // 斜着的单位长射线，距离 0.7 米
  const hit = vr.intersect(77, [0.5, 1, 0.25], [2 / 7, 3 / 7, -6 / 7]);
  assert.deepEqual([hit?.u, hit?.v], [0.25, 0.75]);
  near(hit?.point ?? [], [0.7, 1.3, -0.35]);
  const asked = taken().map(c => c[2] as { vSource: { v: number[] }; vDirection: { v: number[] }; eOrigin: unknown });
  assert.deepEqual(asked.map(p => p.eOrigin), [RAW, RAW]);
  // SHIFT 的逆：转动部分是 [0,0,-1; 0,1,0; 1,0,0]，平移是 (-2, -0.5, -1)。方向只转不移，还是单位长
  near(asked[0]?.vSource.v ?? [], [-2, 0.5, -1]);
  near(asked[0]?.vDirection.v ?? [], [1, 0, 0]);
  near(asked[1]?.vSource.v ?? [], [-2.25, 0.5, -0.5]);
  near(asked[1]?.vDirection.v ?? [], [6 / 7, 3 / 7, 2 / 7]);
});

test('跟着游玩空间：追踪空间编号变化时重新确定基准并重新放置；编号未变、为 0 或读取失败时保持不变；确定基准时无编号的，之后读取到时仅记录', () => {
  const { vr, answers, taken, logs } = wrapped(true);
  const sc = scene(answers);
  vr.poses();
  vr.place(77, UNIT);
  vr.place(77, SPOT);
  vr.place(78, SPOT);
  vr.destroy(78);
  vr.place(80, UNIT);
  // 基准确定后切换为跟随设备：相对设备的变换原样传入，该悬浮窗口不再记录
  vr.place(79, SPOT);
  taken();
  vr.placeOn(79, 3, SPOT);
  assert.deepEqual(taken(), [['IVROverlay.SetOverlayTransformTrackedDeviceRelative', 79, 3, { m: SPOT }]]);
  const idle = [`poses ${RAW} 64`, `prop 0 ${UNIVERSE}`];
  vr.poses();
  assert.deepEqual(brief(taken()), idle);
  for (const [universe, error] of [[0, 0], [9, 1], [0.5, 0], [-3, 0]] as const) {
    sc.universe = universe;
    sc.universeError = error;
    vr.poses();
    assert.deepEqual(brief(taken()), idle);
  }

  // 切换到新的追踪空间，原始空间到站立空间的变换随之更新；头显姿态无效的帧暂不处理
  const next: Mat34 = [1, 0, 0, -1, 0, 1, 0, 0, 0, 0, 1, 3];
  sc.universe = 0x1_0000_0000_0000n;
  sc.universeError = 0;
  sc.shift = next;
  sc.given = { m: new Float32Array(next) };
  sc.lost.add(0);
  let pose = vr.poses();
  near(pose(3).mat, mul(SHIFT, HAND_RAW));
  assert.deepEqual(brief(taken()), idle);
  sc.lost.delete(0);
  pose = vr.poses();
  const calls = taken();
  // 销毁了的 78、跟着设备的 79 不重新放；77 照最近一次的位置
  const refix = [...idle, `poses ${STANDING} 1`, 'GetRawZeroPoseToStandingAbsoluteTrackingPose'];
  assert.deepEqual(brief(calls), [...refix, `place 77 ${RAW}`, `place 80 ${RAW}`]);
  near(sent(calls, 77).m, mul(invert(next), SPOT));
  near(sent(calls, 80).m, invert(next));
  near(pose(3).mat, mul(next, HAND_RAW));
  assert.equal(logs.at(-1), `vr: play space origin from chaperone, universe ${0x1_0000_0000_0000n}, shifted 0.00 m`);
  vr.poses();
  assert.deepEqual(brief(taken()), idle);

  // 又换了一个，SteamVR 给的变换不能用：用头显在两个空间里的姿态算
  const third: Mat34 = [0, 0, -1, 2, 0, 1, 0, 0.25, 1, 0, 0, 1];
  sc.universe = 11;
  sc.shift = third;
  sc.given = 0;
  pose = vr.poses();
  const derived = taken();
  assert.deepEqual(brief(derived), [...refix, `place 77 ${RAW}`, `place 80 ${RAW}`]);
  near(sent(derived, 77).m, mul(invert(third), SPOT));
  near(pose(3).mat, mul(third, HAND_RAW));
  assert.equal(logs.at(-1), 'vr: play space origin from head pose, universe 11, shifted 0.00 m');

  // 再次切换且无法获取任何数据：保留已有基准，每帧重试，警告仅记录一次；可获取时重新确定基准
  sc.universe = 12;
  sc.shift = next;
  sc.blind.add(STANDING);
  const before = logs.length;
  for (let i = 0; i < 3; i++) {
    near(vr.poses()(3).mat, mul(third, HAND_RAW));
    assert.deepEqual(brief(taken()), refix);
  }
  vr.place(77, SPOT);
  near(sent(taken(), 77).m, mul(invert(third), SPOT));
  assert.deepEqual(logs.slice(before), ['warn: vr: cannot read the play space origin, panels stay in the previous play space']);
  sc.blind.clear();
  near(vr.poses()(3).mat, mul(next, HAND_RAW));
  assert.equal(logs.at(-1), 'vr: play space origin from head pose, universe 12, shifted 0.00 m');
  taken();
  // 基准确定后再次无法获取时，再记录一次警告
  sc.universe = 13;
  sc.blind.add(STANDING);
  vr.poses();
  vr.poses();
  assert.deepEqual(logs.slice(-2), ['vr: play space origin from head pose, universe 12, shifted 0.00 m', 'warn: vr: cannot read the play space origin, panels stay in the previous play space']);

  // 确定基准时无法读取编号：之后读取到的第一个编号仅记录(供下次连接使用的基准同样记录)，编号再次变化时才重新确定
  const kept: SpaceMemory = { id: 0n, base: null };
  const late = wrapped(true, kept);
  const ls = scene(late.answers);
  ls.universe = 0;
  late.vr.poses();
  assert.deepEqual({ ...kept }, { id: 0n, base: [...new Float32Array(SHIFT)] });
  ls.universe = 4;
  ls.shift = next;
  ls.given = { m: new Float32Array(next) };
  late.taken();
  near(late.vr.poses()(3).mat, mul(SHIFT, HAND_RAW));
  assert.deepEqual(brief(late.taken()), idle);
  assert.deepEqual({ ...kept }, { id: 4n, base: [...new Float32Array(SHIFT)] });
  ls.universe = 5;
  near(late.vr.poses()(3).mat, mul(next, HAND_RAW));
});

test('跟着游玩空间：同一追踪空间内重新连接时沿用上次的基准；追踪空间不同或无编号时重新获取；收到退出事件或未启用跟随时连接则清除', () => {
  const kept: SpaceMemory = { id: 0n, base: null };
  const first = wrapped(true, kept);
  scene(first.answers);
  first.vr.poses();
  assert.deepEqual({ ...kept }, { id: 7n, base: [...new Float32Array(SHIFT)] });

  // 游玩空间移动后重新连接：SteamVR 提供的变换已包含该移动，沿用的仍是上次的基准
  const moved: Mat34 = [0, 0, 1, 1, 0, 1, 0, -0.5, -1, 0, 0, -2];
  const again = wrapped(true, kept);
  const sc = scene(again.answers);
  sc.shift = moved;
  sc.given = { m: new Float32Array(moved) };
  near(again.vr.poses()(3).mat, mul(SHIFT, HAND_RAW));
  assert.deepEqual(brief(again.taken()), [`poses ${STANDING} 64`, `prop 0 ${UNIVERSE}`, `poses ${RAW} 1`, `poses ${RAW} 64`]);
  assert.deepEqual(again.logs, ['vr: play space origin from last connection, universe 7, shifted 1.00 m']);

  // 追踪空间不同：重新取
  const other = wrapped(true, kept);
  const os = scene(other.answers);
  os.universe = 8;
  os.shift = moved;
  os.given = { m: new Float32Array(moved) };
  near(other.vr.poses()(3).mat, mul(moved, HAND_RAW));
  assert.equal(kept.id, 8n);

  // 没有编号：不接着用
  kept.id = 0n;
  const blank = wrapped(true, kept);
  const bs = scene(blank.answers);
  bs.universe = 0;
  near(blank.vr.poses()(3).mat, mul(SHIFT, HAND_RAW));
  assert.ok(blank.logs[0]?.includes('from chaperone'));

  // 别的事件不动它；收到退出事件清掉
  kept.id = 7n;
  first.answers.set('IVRSystem.PollNextEvent', once(1700));
  first.vr.events();
  assert.equal(kept.id, 7n);
  first.answers.set('IVRSystem.PollNextEvent', once(EVENT_QUIT));
  assert.deepEqual(first.vr.events(), [EVENT_QUIT]);
  assert.deepEqual({ ...kept }, { id: 0n, base: null });
  // 未启用跟随的连接：连接时即清除，收到退出事件时也清除
  kept.id = 7n;
  kept.base = SHIFT;
  const off = wrapped(false, kept);
  assert.deepEqual({ ...kept }, { id: 0n, base: null });
  kept.id = 7n;
  kept.base = SHIFT;
  off.answers.set('IVRSystem.PollNextEvent', once(EVENT_QUIT));
  off.vr.events();
  assert.deepEqual({ ...kept }, { id: 0n, base: null });
});

test('跟着游玩空间：未指定基准保存位置时保存在模块内，同一进程中的下次连接沿用', () => {
  const moved: Mat34 = [0, 0, 1, 1, 0, 1, 0, -0.5, -1, 0, 0, -2];
  const quit = (w: ReturnType<typeof wrapped>): void => {
    w.answers.set('IVRSystem.PollNextEvent', once(EVENT_QUIT));
    w.vr.events();
  };
  const first = wrapped(true, 'module');
  quit(first);                                   // 清除其他测试遗留的基准
  scene(first.answers);
  first.vr.poses();
  assert.deepEqual(first.logs, ['vr: play space origin from chaperone, universe 7, shifted 0.00 m']);
  const again = wrapped(true, 'module');
  const sc = scene(again.answers);
  sc.shift = moved;
  sc.given = { m: new Float32Array(moved) };
  near(again.vr.poses()(3).mat, mul(SHIFT, HAND_RAW));
  assert.deepEqual(again.logs, ['vr: play space origin from last connection, universe 7, shifted 1.00 m']);
  // 以未启用跟随的方式连接一次：清除模块内的基准，启用跟随后再连接时重新获取
  wrapped(false, 'module');
  const fresh = wrapped(true, 'module');
  const fs = scene(fresh.answers);
  fs.shift = moved;
  fs.given = { m: new Float32Array(moved) };
  near(fresh.vr.poses()(3).mat, mul(moved, HAND_RAW));
  assert.deepEqual(fresh.logs, ['vr: play space origin from chaperone, universe 7, shifted 0.00 m']);
  quit(fresh);
});

// ---------- 各悬浮窗口应用共用的包装(components/_shared/openvr) ----------

// 记录调用的假函数表(六个接口都有)：和 wrapped 里的一样，「接口.方法名」和参数记下来，返回 answers 里定的值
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
    system: table('IVRSystem'), overlay: table('IVROverlay'), input: table('IVRInput'),
    applications: table('IVRApplications'), renderModels: table('IVRRenderModels'), compositor: table('IVRCompositor'),
  };
  return { tables, answers, taken: () => calls.splice(0).map(c => [c.name, ...c.args]) };
}

test('包装：基类按给的空间一次取满全部设备的姿态；悬浮窗口按给的空间放；动作集的优先级原样交给 SteamVR', () => {
  const { tables, answers, taken } = recorded();
  const vr = new OpenVrBase(tables);
  const raw = { mDeviceToAbsoluteTracking: { m: POSE }, vVelocity: { v: [0, 0, 0] }, vAngularVelocity: { v: [0, 0, 0] }, eTrackingResult: 200 };
  const step = size('TrackedDevicePose_t');
  answers.set('IVRSystem.GetDeviceToAbsoluteTrackingPose', (_origin: unknown, _predict: unknown, buf: unknown) => {
    koffi.encode(buf, 0, 'TrackedDevicePose_t', { ...raw, bPoseIsValid: true, bDeviceIsConnected: true });
    koffi.encode(buf, 2 * step, 'TrackedDevicePose_t', { ...raw, bPoseIsValid: true, bDeviceIsConnected: false });
  });
  for (const origin of [ORIGIN_STANDING, ORIGIN_RAW]) {
    const pose = vr.posesIn(origin);
    const calls = taken();
    assert.equal(calls.length, 1);
    assert.deepEqual([calls[0]?.[0], calls[0]?.[1], calls[0]?.[2], calls[0]?.[4]], ['IVRSystem.GetDeviceToAbsoluteTrackingPose', origin, 0, MAX_DEVICES]);
    assert.deepEqual([pose(HMD_DEVICE).valid, [...pose(HMD_DEVICE).mat]], [true, POSE]);
    assert.deepEqual([pose(2).valid, pose(1).valid], [false, false]);
    assert.deepEqual([pose(-1), pose(MAX_DEVICES)], [{ valid: false, mat: UNIT }, { valid: false, mat: UNIT }]);
  }

  vr.setTransform(77, ORIGIN_RAW, POSE);
  vr.setTransform(77, ORIGIN_STANDING, UNIT);
  assert.deepEqual(taken(), [
    ['IVROverlay.SetOverlayTransformAbsolute', 77, ORIGIN_RAW, { m: POSE }],
    ['IVROverlay.SetOverlayTransformAbsolute', 77, ORIGIN_STANDING, { m: UNIT }],
  ]);

  vr.activate(5, PRIORITY_BLOCK);
  assert.deepEqual(taken(), [[
    'IVRInput.UpdateActionState', { ulActionSet: 5, ulRestrictedToDevice: 0, ulSecondaryActionSet: 0, unPadding: 0, nPriority: 0x01ffffff }, size('VRActiveActionSet_t'), 1,
  ]]);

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

  // 销毁成功后才释放该键
  answers.set('IVROverlay.CreateOverlay', (_key: unknown, _name: unknown, out: unknown[]) => {
    out[0] = 9;
    return 0;
  });
  assert.equal(vr.overlay('app:mark', 'Mark'), 9);
  vr.destroy(9);
  answers.set('IVROverlay.CreateOverlay', OVERLAY_KEY_IN_USE);
  assert.throws(() => vr.overlay('app:mark', 'Mark'), /创建悬浮窗口 app:mark 失败 17/);
  assert.deepEqual(taken().map(c => c[0]), ['IVROverlay.CreateOverlay', 'IVROverlay.DestroyOverlay', 'IVROverlay.CreateOverlay']);
});

test('包装：读一维模拟动作传的是自己结构体的大小，给出 x；返回错误码、没绑按键时是 null', () => {
  const { tables, answers, taken } = recorded();
  const vr = new OpenVrBase(tables);
  const analog = (data: Record<string, unknown>) => (_action: unknown, d: Record<string, unknown>): number => {
    Object.assign(d, data);
    return 0;
  };
  answers.set('IVRInput.GetAnalogActionData', 7);
  assert.equal(vr.axis(2, 3), null);
  assert.deepEqual(taken(), [['IVRInput.GetAnalogActionData', 2, {}, size('InputAnalogActionData_t'), 3]]);
  answers.set('IVRInput.GetAnalogActionData', analog({ bActive: false, x: 0.5 }));
  assert.equal(vr.axis(2, 3), null);
  answers.set('IVRInput.GetAnalogActionData', analog({ bActive: true, x: 0.5, y: 0.1, z: 0.2, deltaX: 0.3 }));
  assert.equal(vr.axis(2, 3), 0.5);
  answers.set('IVRInput.GetAnalogActionData', analog({ bActive: true, x: 0 }));
  assert.equal(vr.axis(2, 3), 0);
});

test('包装：动作的状态来自哪个按键，数字的和模拟的各读自己的结构体；返回错误码、没绑按键、SteamVR 没给出时是 null', () => {
  const { tables, answers, taken } = recorded();
  const vr = new OpenVrBase(tables);
  const gives = (data: Record<string, unknown>) => (_action: unknown, d: Record<string, unknown>): number => {
    Object.assign(d, data);
    return 0;
  };
  for (const [kind, fn, struct] of [['digital', 'GetDigitalActionData', 'InputDigitalActionData_t'], ['analog', 'GetAnalogActionData', 'InputAnalogActionData_t']] as const) {
    answers.set(`IVRInput.${fn}`, 7);
    assert.equal(vr.origin(kind, 2, 3), null);
    assert.deepEqual(taken(), [[`IVRInput.${fn}`, 2, {}, size(struct), 3]]);
    answers.set(`IVRInput.${fn}`, gives({ bActive: false, activeOrigin: 5 }));
    assert.equal(vr.origin(kind, 2, 3), null);
    answers.set(`IVRInput.${fn}`, gives({ bActive: true, activeOrigin: 0 }));
    assert.equal(vr.origin(kind, 2, 3), null);
    answers.set(`IVRInput.${fn}`, gives({ bActive: true, activeOrigin: 0x2000000000000001n }));
    assert.equal(vr.origin(kind, 2, 3), 0x2000000000000001n);
    taken();
  }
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
  answers.set('IVRSystem.GetEyeToHeadTransform', { m: new Float32Array(offset) });
  near(eyes.eyeToHead(EYE_RIGHT), offset);
  assert.deepEqual(taken().map(c => [c[0], c[1]]), [['IVRSystem.GetEyeToHeadTransform', 1]]);
  answers.set('IVRSystem.GetEyeToHeadTransform', { m: new Float32Array(12) });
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
