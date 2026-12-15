// 从 vendor/onnxruntime/onnxruntime_c_api.h 生成 components/screen-translate/src/ort-api.ts：接口版本号和 OrtApi 里的函数名顺序。
// OrtApi 是按声明顺序排列的函数指针，第 i 个函数位于偏移 i × 8 字节处。
// 用法：node scripts/gen-ort.ts

import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const HEADER = 'vendor/onnxruntime/onnxruntime_c_api.h';
const OUT = 'components/screen-translate/src/ort-api.ts';
const PER_LINE = 4;   // 生成的文件里一行写几个函数名

// OrtApi 的成员的四种写法：ORT_API2_STATUS(名字, …)、ORT_API_T(返回类型, 名字, …)、ORT_CLASS_RELEASE(X)(名字是 Release + X)、
// 返回类型(ORT_API_CALL *名字)(…)
const MEMBER = /ORT_API2_STATUS\(\s*(\w+)\s*,|ORT_API_T\(\s*[^,]+,\s*(\w+)\s*[,)]|ORT_CLASS_RELEASE\(\s*(\w+)\s*\)|\(\s*ORT_API_CALL\s*\*\s*(\w+)\s*\)/g;

// 去掉注释的头文件
export function withoutComments(header: string): string {
  return header.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

// 头文件里的接口版本号(#define ORT_API_VERSION)
export function apiVersion(header: string): number {
  const text = /^#define\s+ORT_API_VERSION\s+(\d+)\s*$/m.exec(header)?.[1];
  if (text === undefined) throw new Error('头文件中未找到 ORT_API_VERSION');
  return Number(text);
}

// struct OrtApi 的花括号里的内容(不含注释)
export function apiBody(header: string): string {
  const body = /\nstruct OrtApi \{\n([\s\S]*?)\n\};/.exec(withoutComments(header))?.[1];
  if (body === undefined) throw new Error('头文件中未找到 struct OrtApi');
  return body;
}

// OrtApi 里的函数名，按声明顺序
export function apiMethods(header: string): string[] {
  const names = [...apiBody(header).matchAll(MEMBER)].map(m => m[1] ?? m[2] ?? (m[3] === undefined ? m[4] : `Release${m[3]}`));
  const methods = names.filter(name => name !== undefined);
  if (new Set(methods).size !== methods.length) throw new Error('OrtApi 里有重名的函数');
  return methods;
}

// 生成的文件内容
export function render(header: string): string {
  const methods = apiMethods(header);
  const out = [
    '// 由 scripts/gen-ort.ts 从 onnxruntime_c_api.h 生成，请勿手动修改。',
    '',
    `export const ORT_API_VERSION = ${apiVersion(header)};`,
    'export const ORT_API_METHODS = [',
  ];
  for (let i = 0; i < methods.length; i += PER_LINE) out.push(`  ${methods.slice(i, i + PER_LINE).map(m => `'${m}'`).join(', ')},`);
  out.push('] as const;', '');
  return out.join('\n');
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  fs.writeFileSync(path.join(root, OUT), render(fs.readFileSync(path.join(root, HEADER), 'utf8')));
  console.log(`已生成 ${OUT}`);
}
