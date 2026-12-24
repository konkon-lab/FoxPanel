// 以 vendor/librime/ 的两个 C 头文件为准，核对输入法组件里 librime 的函数表(components/ime/src/rime-api.ts，由 scripts/gen-rime.ts 生成)，
// 和 rime.ts 用到的函数的序号、原型的参数个数。rime.ts 在加载时按线程的启动参数取 koffi，这里不导入它，读它的源码。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RIME_API_METHODS, RIME_LEVERS_API_METHODS, RIME_MODULE_FIELDS } from '../components/ime/src/rime-api.ts';
import { withoutComments } from '../scripts/c-headers.ts';
import { apiMethods, leversMethods, moduleFields, render } from '../scripts/gen-rime.ts';
import { LIBRIME } from '../scripts/vendor-rime.ts';

const read = (file: string): string => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const api = read('vendor/librime/rime_api.h');
const levers = read('vendor/librime/rime_levers_api.h');
const source = read('components/ime/src/rime.ts');

// rime.ts 用到的 RimeApi 函数和它们的序号
const USED: Readonly<Record<string, number>> = {
  setup: 0, initialize: 2, finalize: 3, start_maintenance: 4, join_maintenance_thread: 6, create_session: 13, cleanup_all_sessions: 17, process_key: 18,
  clear_composition: 20, get_commit: 21, free_commit: 22, get_context: 23, free_context: 24, set_option: 27, select_schema: 34,
  simulate_key_sequence: 47, find_module: 49, get_input: 69, select_candidate: 71,
  candidate_list_next: 76, candidate_list_end: 77, candidate_list_from_index: 79,
};

// rime.ts 的 PROTOS：函数名 → 原型
const protos = new Map([...(/\nconst PROTOS = \{\n([\s\S]*?)\n\} as const/.exec(source)?.[1] ?? '').matchAll(/^ {2}(\w+): '([^']+)',$/gm)].map(m => [m[1] ?? '', m[2] ?? '']));

// 参数表里的参数个数
const count = (params: string): number => params.split(',').map(s => s.trim()).filter(s => s !== '' && s !== 'void').length;

test('rime-api.ts 与生成脚本从头文件生成的内容一致', () => {
  assert.equal(read('components/ime/src/rime-api.ts'), render(api, levers, LIBRIME));
  assert.deepEqual([...RIME_API_METHODS], apiMethods(api));
  assert.deepEqual([...RIME_LEVERS_API_METHODS], leversMethods(levers));
  assert.deepEqual([RIME_API_METHODS.length, RIME_LEVERS_API_METHODS.length], [98, 32]);
  assert.deepEqual([...RIME_MODULE_FIELDS], ['data_size', 'module_name', 'initialize', 'finalize', 'get_api']);
});

test('rime.ts 用到的函数在函数表里的序号', () => {
  assert.deepEqual(Object.fromEntries([...protos.keys()].map(name => [name, RIME_API_METHODS.indexOf(name as never)])), USED);
  assert.deepEqual([RIME_LEVERS_API_METHODS.indexOf('export_user_dict'), RIME_LEVERS_API_METHODS.indexOf('import_user_dict')], [29, 30]);
  assert.equal(RIME_MODULE_FIELDS.indexOf('get_api'), 4);
});

test('rime.ts 的原型：参数个数与头文件一致，返回值是否为空与头文件一致', () => {
  const code = withoutComments(api);
  for (const [name, proto] of protos) {
    const declared = new RegExp(`([^;{}]*?)\\(\\s*\\*\\s*${name}\\s*\\)\\s*\\(((?:[^()]|\\([^()]*\\))*)\\)`).exec(code.slice(code.indexOf('typedef struct RIME_FLAVORED(rime_api_t)')));
    const own = /^(.+?)\s*__cdecl \w+\((.*)\)$/.exec(proto);
    assert.ok(declared && own, name);
    assert.equal(count(own[2] ?? ''), count(declared[2] ?? ''), name);
    assert.equal(own[1]?.trim() === 'void', declared[1]?.trim() === 'void', name);
  }
});

test('头文件的写法不认识时报错', () => {
  const struct = (body: string): string => `typedef struct rime_module_t {\n${body}\n} RimeModule;`;
  assert.deepEqual(moduleFields(struct('  int data_size;\n  // note; here\n  void (*finalize)(void);')), ['data_size', 'finalize']);
  assert.throws(() => moduleFields('typedef struct other_t {\n} Other;'), /rime_module_t/);
  assert.throws(() => moduleFields(struct('  int data_size;\n  int a;\n  int a;')), /重名/);
  assert.throws(() => moduleFields(struct('  int a;')), /data_size/);
  assert.throws(() => moduleFields(struct('  int data_size;\n  int a[4];')), /不认识的成员/);
});
