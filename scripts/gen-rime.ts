// 从 vendor/librime/ 的两个 C 头文件生成 components/ime/src/rime-api.ts：RimeApi、RimeLeversApi 里的函数名顺序，RimeModule 的成员顺序。
// 三个结构体都以 int data_size 开头，其后的成员均为指针，按 8 字节对齐：函数表里第 i 个函数位于偏移 8 + i × 8 字节处。
// 用法：node scripts/gen-rime.ts

import fs from 'node:fs';
import path from 'node:path';
import { LIBRIME } from './vendor-rime.ts';

const root = path.resolve(import.meta.dirname, '..');
const API_HEADER = 'vendor/librime/rime_api.h';
const LEVERS_HEADER = 'vendor/librime/rime_levers_api.h';
const OUT = 'components/ime/src/rime-api.ts';
const PER_LINE = 4;   // 生成的文件里一行写几个名字

// 结构体各成员的声明，按顺序；open、close 是它在头文件里开头和结尾的写法。找不到时抛出异常
function members(header: string, open: string, close: string): string[] {
  const code = header.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const from = code.indexOf(open);
  const to = code.indexOf(close, from);
  if (from < 0 || to < 0) throw new Error(`头文件中未找到 ${open}`);
  return code.slice(from + open.length, to).split(';').map(s => s.trim()).filter(Boolean);
}

// 一个成员的名字：函数指针取「(*名字)」，其余取最后一个标识符。写法不认识时抛出异常
function nameOf(member: string): string {
  const name = /^[^(]*\(\s*\*\s*(\w+)\s*\)\s*\(/.exec(member)?.[1] ?? /^[^()]*?(\w+)$/.exec(member)?.[1];
  if (name === undefined) throw new Error(`不认识的成员：${member}`);
  return name;
}

// 结构体的成员名，按顺序；重名、第一个成员不是 data_size 时抛出异常
function names(header: string, open: string, close: string): string[] {
  const all = members(header, open, close).map(nameOf);
  if (new Set(all).size !== all.length) throw new Error(`${open} 里有重名的成员`);
  if (all[0] !== 'data_size') throw new Error(`${open} 的第一个成员不是 data_size`);
  return all;
}

// RimeApi 里的函数名，按声明顺序(不含开头的 data_size)
export const apiMethods = (header: string): string[] =>
  names(header, 'typedef struct RIME_FLAVORED(rime_api_t) {', '} RIME_FLAVORED(RimeApi);').slice(1);

// RimeLeversApi 里的函数名，按声明顺序(不含开头的 data_size)
export const leversMethods = (header: string): string[] =>
  names(header, 'typedef struct RIME_FLAVORED(rime_levers_api_t) {', '} RIME_FLAVORED(RimeLeversApi);').slice(1);

// RimeModule 的成员名，按声明顺序(含开头的 data_size)
export const moduleFields = (header: string): string[] => names(header, 'typedef struct rime_module_t {', '} RimeModule;');

// 一个名字数组的写法
function list(name: string, items: readonly string[]): string[] {
  const out = [`export const ${name} = [`];
  for (let i = 0; i < items.length; i += PER_LINE) out.push(`  ${items.slice(i, i + PER_LINE).map(m => `'${m}'`).join(', ')},`);
  return [...out, '] as const;'];
}

// 生成的文件内容；api、levers 是两个头文件的内容，version 是 librime 的版本
export function render(api: string, levers: string, version: string): string {
  return [
    `// 由 scripts/gen-rime.ts 从 librime ${version} 的 rime_api.h 和 rime_levers_api.h 生成，请勿手动修改。`,
    '',
    ...list('RIME_API_METHODS', apiMethods(api)),
    ...list('RIME_LEVERS_API_METHODS', leversMethods(levers)),
    ...list('RIME_MODULE_FIELDS', moduleFields(api)),
    '',
  ].join('\n');
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
  fs.writeFileSync(path.join(root, OUT), render(read(API_HEADER), read(LEVERS_HEADER), LIBRIME));
  console.log(`已生成 ${OUT}`);
}
