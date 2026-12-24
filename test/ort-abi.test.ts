// 以 vendor/onnxruntime/onnxruntime_c_api.h 为准核对截图翻译组件里 ONNX Runtime 的声明：ort-api.ts 与生成脚本从头文件生成的内容是否一致，
// ort.ts 里手写的每条原型的调用约定、返回值、参数个数和各参数的基本类型，用到的枚举值，入口和 OrtApiBase 的成员顺序，
// vendor 脚本取的运行库的版本和接口版本是不是同一个。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import koffi from 'koffi';
import { ORT_API_METHODS, ORT_API_VERSION } from '../components/screen-translate/src/ort-api.ts';
import * as ORT from '../components/screen-translate/src/ort.ts';
import { withoutComments } from '../scripts/c-headers.ts';
import { apiBody, apiMethods, apiVersion, render } from '../scripts/gen-ort.ts';
import { ORT as RUNTIME_VERSION } from '../scripts/vendor-ocr.ts';

const read = (file: string): string => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const header = read('../vendor/onnxruntime/onnxruntime_c_api.h');
const code = withoutComments(header);
const body = apiBody(header);

// 参数、返回值的基本类型
type Kind = 'void' | 'int' | 'uint32' | 'size' | 'string' | 'strings' | 'wide-string' | 'int*' | 'int64*' | 'size*' | 'pointer';

// 头文件里的枚举：名字 → 各成员的值。没写值的成员是前一个加 1，值写成另一个成员名的取那个成员的值，写成别的算式的记成 NaN
function enums(): Map<string, Map<string, number>> {
  const all = new Map<string, Map<string, number>>();
  for (const m of code.matchAll(/typedef enum (\w+) \{([^}]*)\}/g)) {
    const members = new Map<string, number>();
    let next = 0;
    for (const item of (m[2] ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
      const [name = '', value] = item.split('=').map(s => s.trim());
      if (value !== undefined) next = /^-?(0x[0-9a-f]+|\d+)$/i.test(value) ? Number(value) : members.get(value) ?? NaN;
      members.set(name, next++);
    }
    all.set(m[1] ?? '', members);
  }
  return all;
}
const ENUMS = enums();
function enumValue(type: string, name: string): number {
  const value = ENUMS.get(type)?.get(name);
  return value !== undefined && Number.isInteger(value) ? value : assert.fail(`${type}.${name}`);
}

// 一组字符串作参数的写法；写成 char ** 的是输出
const CONST_STRINGS = /\bconst char ?\* ?const ?\*/;

// 头文件里一个类型的写法(去掉了 SAL 标注和参数名)→ 基本类型
function headerKind(type: string): Kind {
  const t = type.replace(/\bconst\b|\benum\b|\bstruct\b/g, ' ').replace(/\s+/g, ' ').replace(/ ?\* ?/g, '*').trim();
  if (t === 'void') return 'void';
  if (t === 'size_t') return 'size';
  if (t === 'uint32_t') return 'uint32';
  // OrtErrorCode 是 onnxruntime_error_code.h 里的枚举
  if (t === 'int' || t === 'OrtErrorCode' || ENUMS.has(t)) return 'int';
  if (t === 'char*') return 'string';
  if (t === 'char**' && CONST_STRINGS.test(type)) return 'strings';
  if (t === 'ORTCHAR_T*') return 'wide-string';
  if (t === 'int64_t*') return 'int64*';
  if (t === 'size_t*') return 'size*';
  if (t === 'int*' || (t.endsWith('*') && !t.slice(0, -1).includes('*') && ENUMS.has(t.slice(0, -1)))) return 'int*';
  if (t.endsWith('*')) return 'pointer';
  return assert.fail(`头文件里不认识的类型：${type}`);
}

// 声明字符串里一个类型的写法 → 基本类型。接口里的字符串参数在声明里写成 const char *，当作输出取回来再释放的写成 void *
function koffiKind(type: string): Kind {
  const t = type.replace(/\b_Out_\b|\b_Inout_\b|\bconst\b/g, ' ').replace(/\s+/g, ' ').replace(/ ?\* ?/g, '*').trim();
  if (t === 'void') return 'void';
  if (t === 'size_t') return 'size';
  if (t === 'uint32_t') return 'uint32';
  if (t === 'int') return 'int';
  if (t === 'char*') return 'string';
  if (t === 'char**') return 'strings';
  if (t === 'str16') return 'wide-string';
  if (t === 'int64_t*') return 'int64*';
  if (t === 'size_t*') return 'size*';
  if (t === 'int*') return 'int*';
  if (t.endsWith('*')) return 'pointer';
  return assert.fail(`声明里不认识的类型：${type}`);
}

// 括号里的参数表按最外层的逗号拆开
function split(params: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (const [i, c] of [...params].entries()) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      out.push(params.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, params.slice(from)].map(s => s.trim()).filter(s => s !== '' && s !== 'void');
}

// 头文件里的一个参数：去掉 SAL 标注和末尾的参数名
const headerParam = (text: string): Kind => headerKind(text.replace(/\b_[A-Z][A-Za-z_]*_(\([^)]*\))?/g, ' ').trim().replace(/\b\w+$/, ''));
// 声明字符串里的一个参数：去掉末尾的参数名
const koffiParam = (text: string): Kind => koffiKind(text.trim().replace(/\b\w+$/, ''));

interface Signature { returns: Kind; params: Kind[] }

// 从 at 处的左括号起，到和它配对的右括号为止，括号里的内容
function parenthesized(text: string, at: number): string {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(at + 1, i);
  }
  return assert.fail('括号不配对');
}

// OrtApi(或 OrtApiBase)的花括号里一个成员的签名
function member(source: string, name: string): Signature {
  const status = new RegExp(`ORT_API2_STATUS\\(\\s*${name}\\s*,`).exec(source);
  if (status) return { returns: 'pointer', params: split(parenthesized(source, status.index + 'ORT_API2_STATUS'.length)).slice(1).map(headerParam) };
  const release = /^Release(\w+)$/.exec(name);
  if (release && new RegExp(`ORT_CLASS_RELEASE\\(\\s*${release[1]}\\s*\\)`).test(source)) {
    // #define ORT_CLASS_RELEASE(X) void(ORT_API_CALL * Release##X)(_Frees_ptr_opt_ Ort##X * input)
    assert.match(code, /#define ORT_CLASS_RELEASE\(X\) void\(ORT_API_CALL \* Release##X\)\(_Frees_ptr_opt_ Ort##X \* input\)/);
    return { returns: 'void', params: ['pointer'] };
  }
  const plain = new RegExp(`([\\w \\*]+?)\\(\\s*ORT_API_CALL\\s*\\*\\s*${name}\\s*\\)\\s*\\(`).exec(source);
  if (plain) return { returns: headerKind(plain[1] ?? ''), params: split(parenthesized(source, plain.index + plain[0].length - 1)).map(headerParam) };
  return assert.fail(`头文件里没有 ${name}`);
}

// 一条声明的签名、调用约定和括号前的名字
function declared(decl: string): Signature & { convention: string; name: string } {
  const m = /^(.+?)\s*\b(__stdcall)\s+(\w+)\((.*)\)$/.exec(decl) ?? assert.fail(`声明的写法不对：${decl}`);
  return { returns: koffiKind(m[1] ?? ''), convention: m[2] ?? '', name: m[3] ?? '', params: split(m[4] ?? '').map(koffiParam) };
}

test('ort-api.ts 与生成脚本从头文件生成的内容一致；接口版本和函数顺序与头文件一致', () => {
  assert.equal(read('../components/screen-translate/src/ort-api.ts'), render(header));
  assert.equal(ORT_API_VERSION, apiVersion(header));
  assert.equal(ORT_API_VERSION, Number(/^#define ORT_API_VERSION (\d+)$/m.exec(header)?.[1]));
  assert.deepEqual([...ORT_API_METHODS], apiMethods(header));
  // 函数表里每个成员都是一个函数指针：成员的个数就是分号的个数
  assert.equal(ORT_API_METHODS.length, body.split(';').length - 1);
  assert.equal(new Set(ORT_API_METHODS).size, ORT_API_METHODS.length);
  assert.deepEqual(['CreateEnv', 'CreateSession', 'Run', 'ReleaseEnv'].map(name => ORT_API_METHODS.indexOf(name as never)), [3, 7, 9, 92]);
});

test('Windows 上接口的调用约定是 __stdcall，路径是宽字符', () => {
  assert.match(header, /#ifdef _WIN32[\s\S]{0,2000}?#define ORT_API_CALL __stdcall\n#define ORT_MUST_USE_RESULT\n#define ORTCHAR_T wchar_t\n#else/);
});

test('入口和 OrtApiBase：成员顺序、原型与头文件一致', () => {
  assert.match(code, /ORT_EXPORT const OrtApiBase\* ORT_API_CALL OrtGetApiBase\(void\) NO_EXCEPTION;/);
  assert.deepEqual(declared(ORT.ENTRY_PROTO), { returns: 'pointer', convention: '__stdcall', name: 'OrtGetApiBase', params: [] });
  const base = /\nstruct OrtApiBase \{\n([\s\S]*?)\n\};/.exec(code)?.[1] ?? assert.fail('struct OrtApiBase');
  assert.deepEqual([...ORT.BASE_METHODS], [...base.matchAll(/\(\s*ORT_API_CALL\s*\*\s*(\w+)\s*\)/g)].map(m => m[1]));
  assert.deepEqual(Object.keys(ORT.BASE_PROTOS), [...ORT.BASE_METHODS]);
  for (const name of ORT.BASE_METHODS) {
    const { convention, name: typeName, ...signature } = declared(ORT.BASE_PROTOS[name]);
    assert.deepEqual(signature, member(base, name), name);
    assert.deepEqual([convention, typeName], ['__stdcall', `Ort_${name}`]);
  }
});

for (const [name, decl] of Object.entries(ORT.PROTOS)) {
  test(`原型 ${name}：调用约定、返回值、参数个数和类型与头文件一致`, () => {
    assert.ok(ORT_API_METHODS.includes(name as never));
    const { convention, name: typeName, ...signature } = declared(decl);
    assert.deepEqual(signature, member(body, name));
    assert.deepEqual([convention, typeName], ['__stdcall', `Ort_${name}`]);
    // koffi 能够解析该声明
    assert.doesNotThrow(() => koffi.proto(decl));
  });
}

test('返回 OrtStatus * 的函数在声明中返回 void *，其余与头文件一致', () => {
  const returns = Object.fromEntries(Object.entries(ORT.PROTOS).map(([name, decl]) => [name, declared(decl).returns]));
  const other = Object.entries(returns).filter(([, kind]) => kind !== 'pointer');
  assert.deepEqual(Object.fromEntries(other), {
    GetErrorCode: 'int', GetErrorMessage: 'string', ReleaseEnv: 'void', ReleaseStatus: 'void', ReleaseMemoryInfo: 'void', ReleaseSession: 'void',
    ReleaseValue: 'void', ReleaseTensorTypeAndShapeInfo: 'void', ReleaseSessionOptions: 'void',
  });
});

test('枚举值与头文件一致', () => {
  assert.equal(ORT.ORT_LOGGING_LEVEL_ERROR, enumValue('OrtLoggingLevel', 'ORT_LOGGING_LEVEL_ERROR'));
  assert.equal(ORT.ORT_ENABLE_ALL, enumValue('GraphOptimizationLevel', 'ORT_ENABLE_ALL'));
  assert.equal(ORT.ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, enumValue('ONNXTensorElementDataType', 'ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT'));
  assert.equal(ORT.ORT_SEQUENTIAL, enumValue('ExecutionMode', 'ORT_SEQUENTIAL'));
  assert.equal(ORT.OrtArenaAllocator, enumValue('OrtAllocatorType', 'OrtArenaAllocator'));
  assert.equal(ORT.OrtMemTypeDefault, enumValue('OrtMemType', 'OrtMemTypeDefault'));
  assert.deepEqual(
    [ORT.ORT_LOGGING_LEVEL_ERROR, ORT.ORT_ENABLE_ALL, ORT.ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, ORT.OrtArenaAllocator, ORT.OrtMemTypeDefault],
    [3, 99, 1, 1, 0],
  );
});

test('vendor 脚本获取的运行库次版本号等于接口版本', () => {
  assert.match(RUNTIME_VERSION, /^1\.\d+\.\d+$/);
  assert.equal(Number(RUNTIME_VERSION.split('.')[1]), ORT_API_VERSION);
});

test('库句柄始终保留：被回收会导致 DLL 卸载，此后释放会话将崩溃', () => {
  const source = read('../components/screen-translate/src/ort.ts');
  assert.match(source, /\nconst libs = new Map<string, LibraryHandle>\(\);\nfunction loadLib\(koffi: Koffi, file: string\): LibraryHandle \{\n  let lib = libs\.get\(file\);\n  if \(!lib\) libs\.set\(file, lib = koffi\.load\(file\)\);\n  return lib;\n\}/);
  assert.equal(source.match(/koffi\.load\(/g)?.length, 1);
  assert.match(source, /const base = loadLib\(koffi, dll\)\.func\(ENTRY_PROTO\)\(\) as Pointer;/);
});

test('各项的乘积', () => {
  assert.deepEqual([ORT.sizeOf([]), ORT.sizeOf([2, 3, 4]), ORT.sizeOf([1, 0, 5])], [1, 24, 0]);
});
