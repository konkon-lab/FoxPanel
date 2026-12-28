// 以 vendor/librime/ 的两个 C 头文件为准，核对输入法组件里 librime 的函数表(components/ime/src/rime-api.ts，由 scripts/gen-rime.ts 生成)，
// 和 rime.ts 的每个操作实际调用的函数、参数个数、返回值。
// 这个文件同时是 rime.ts 用的 worker-koffi.ts：类型和内存用真的 koffi，函数表和函数由假的 librime 代替，所以 rime.ts 在测试里用 import() 加载。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import koffi, { type TypeObject } from 'koffi';
import { RIME_API_METHODS, RIME_LEVERS_API_METHODS, RIME_MODULE_FIELDS } from '../components/ime/src/rime-api.ts';
import { withoutComments } from '../scripts/c-headers.ts';
import { apiMethods, leversMethods, moduleFields, render } from '../scripts/gen-rime.ts';
import { LIBRIME } from '../scripts/vendor-rime.ts';

const read = (file: string): string => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const api = read('vendor/librime/rime_api.h');
const levers = read('vendor/librime/rime_levers_api.h');

// ---------- 假的 librime ----------

const POINTER_BYTES = 8;   // 64 位进程里指针的字节数
const SESSION = 7;

// 函数表和模块，以及从中按偏移取得的指针
type Table = 'api' | 'levers' | 'module';
interface Pointer { table: Table; offset: number }
const isTable = (v: unknown): v is Table => v === 'api' || v === 'levers' || v === 'module';

// 一次原生调用：调用的指针、原型、参数
interface Call { at: Pointer; proto: TypeObject; args: unknown[] }
const calls: Call[] = [];

// 函数表里的指针对应的函数名，次序取自头文件；data_size 占第一个指针的位置
function nameOf({ table, offset }: Pointer): string {
  if (table === 'module') return `module.${moduleFields(api)[offset / POINTER_BYTES] ?? '?'}`;
  return (table === 'api' ? apiMethods(api) : leversMethods(levers))[offset / POINTER_BYTES - 1] ?? '?';
}

// 各函数的返回值，没有列出的返回 0；words 是候选迭代器依次给出的次数，导出的用户词库有两个词
let words = 0;
const answers: Readonly<Record<string, (...args: unknown[]) => unknown>> = {
  start_maintenance: () => 1, create_session: () => SESSION, process_key: () => 1, select_candidate: () => 1,
  get_commit: () => 1, get_context: () => 1, get_input: () => 'ni', candidate_list_from_index: () => 1, candidate_list_next: () => (words-- > 0 ? 1 : 0),
  find_module: () => 'module', 'module.get_api': () => 'levers', import_user_dict: () => 3,
  export_user_dict: (_dict, file) => {
    fs.writeFileSync(String(file), '# 说明\r\n甲\tjia\t4\r\n乙\tyi\t2\r\n');
    return 2;
  },
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-abi-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

export default {
  ...koffi,
  load: () => ({ func: () => () => 'api' }),
  decode: (from: unknown, ...rest: unknown[]): unknown =>
    (isTable(from) ? { table: from, offset: rest[0] } : (koffi.decode as (...args: unknown[]) => unknown)(from, ...rest)),
  call(at: Pointer, proto: TypeObject, ...args: unknown[]): unknown {
    calls.push({ at, proto, args });
    return answers[nameOf(at)]?.(...args) ?? 0;
  },
};

registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier.endsWith('/worker-koffi.ts') ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});

// 创建 Rime 并依次执行它的全部操作，返回各操作的名字和期间的原生调用
async function everyOperation(): Promise<[string, Call[]][]> {
  const { Rime } = await import('../components/ime/src/rime.ts');
  const done: [string, Call[]][] = [];
  const step = <T>(name: string, run: () => T): T => {
    const result = run();
    done.push([name, calls.splice(0)]);
    return result;
  };
  const rime = step('创建', () => new Rime({ dll: import.meta.filename, shared: 's', user: tmp, prebuilt: 'p', staging: tmp }));
  step('选方案', () => { rime.useSchema('luna', { simplification: true }); });
  step('再选同一方案', () => { rime.useSchema('luna', { simplification: false }); });
  step('按键', () => { rime.key('Return'); });
  assert.equal(step('字符', () => rime.char('a')), true);
  assert.equal(step('取上屏文字', () => rime.commit()), '');
  assert.deepEqual(step('取输入串', () => rime.composition()), { text: '', caret: 0, start: 0 });
  assert.equal(step('取原始输入', () => rime.input()), 'ni');
  step('替换原始输入', () => { rime.setInput("MI'gam"); });
  assert.equal(step('取属性', () => rime.property('spellings')), '');
  words = 2;
  assert.equal(step('取候选', () => rime.candidates(5, 9)).items.length, 2);
  assert.equal(step('选候选', () => rime.select(3)), true);
  assert.equal(step('导入词库', () => rime.importUserDict('dict', 'file')), 3);
  fs.mkdirSync(path.join(tmp, 'luna.userdb'));
  assert.deepEqual(step('删除用户词', () => rime.dropUserWords(word => word === '甲')), { count: 1, failed: [] });
  step('重新部署', () => { rime.redeploy(); });
  step('结束', () => { rime.close(); });
  return done;
}
const operations = everyOperation();

// ---------- 核对 ----------

test('rime-api.ts 与生成脚本从头文件生成的内容一致', () => {
  assert.equal(read('components/ime/src/rime-api.ts'), render(api, levers, LIBRIME));
  assert.deepEqual([...RIME_API_METHODS], apiMethods(api));
  assert.deepEqual([...RIME_LEVERS_API_METHODS], leversMethods(levers));
  assert.deepEqual([RIME_API_METHODS.length, RIME_LEVERS_API_METHODS.length], [98, 32]);
  assert.deepEqual([...RIME_MODULE_FIELDS], ['data_size', 'module_name', 'initialize', 'finalize', 'get_api']);
});

test('rime.ts 的各操作依次调用的函数，和传入的会话、序号、键码', async () => {
  const plain = (v: unknown): unknown => (typeof v === 'bigint' || (typeof v === 'object' && v !== null) ? '(内存)' : v);
  const seen = (await operations).map(([step, list]) => [step, ...list.map(c => [nameOf(c.at), ...c.args.map(plain)].join(' '))]);
  assert.deepEqual(seen, [
    ['创建', 'setup (内存)', 'initialize (内存)', 'start_maintenance 1', 'join_maintenance_thread', 'create_session'],
    ['选方案', 'clear_composition 7', 'select_schema 7 luna', 'set_option 7 simplification 1'],
    ['再选同一方案', 'set_option 7 simplification 0'],
    ['按键', 'simulate_key_sequence 7 {Return}'],
    ['字符', 'get_caret_pos 7', 'get_input 7', 'get_context 7 (内存)', 'free_context (内存)', 'process_key 7 97 0', 'get_input 7'],
    ['取上屏文字', 'get_commit 7 (内存)', 'free_commit (内存)'],
    ['取输入串', 'get_context 7 (内存)', 'free_context (内存)'],
    ['取原始输入', 'get_input 7'],
    ['替换原始输入', "set_input 7 MI'gam"],
    ['取属性', 'get_property 7 spellings (内存) 4096'],
    ['取候选', 'candidate_list_from_index 7 (内存) 5', 'candidate_list_next (内存)', 'candidate_list_next (内存)', 'candidate_list_next (内存)', 'candidate_list_end (内存)'],
    ['选候选', 'select_candidate 7 3'],
    ['导入词库', 'cleanup_all_sessions', 'find_module levers', 'module.get_api', 'import_user_dict dict file', 'create_session'],
    ['删除用户词', 'cleanup_all_sessions', 'find_module levers', 'module.get_api', `export_user_dict luna ${path.join(tmp, 'user_words.txt')}`,
      'find_module levers', 'module.get_api', `import_user_dict luna ${path.join(tmp, 'user_words.txt')}`, 'create_session'],
    ['重新部署', 'cleanup_all_sessions', 'start_maintenance 1', 'join_maintenance_thread', 'create_session'],
    ['结束', 'finalize'],
  ]);
});

test('rime.ts 的原型：参数个数与头文件一致，和传入的个数一致；返回值是否为空与头文件一致', async () => {
  // 参数表里的参数个数
  const count = (params: string): number => params.split(',').map(s => s.trim()).filter(s => s !== '' && s !== 'void').length;
  const declarations = { api: withoutComments(api).slice(withoutComments(api).indexOf('typedef struct RIME_FLAVORED(rime_api_t)')), levers: withoutComments(levers), module: withoutComments(api) };
  for (const { at, proto, args } of (await operations).flatMap(([, list]) => list)) {
    const name = nameOf(at);
    const declared = new RegExp(`([^;{}]*?)\\(\\s*\\*\\s*${name.replace('module.', '')}\\s*\\)\\s*\\(((?:[^()]|\\([^()]*\\))*)\\)`).exec(declarations[at.table]);
    assert.ok(declared && proto.proto && Array.isArray(proto.proto.arguments), name);
    assert.deepEqual([proto.proto.arguments.length, args.length], [count(declared[2] ?? ''), count(declared[2] ?? '')], name);
    assert.equal(proto.proto.result.primitive === 'Void', declared[1]?.trim() === 'void', name);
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
