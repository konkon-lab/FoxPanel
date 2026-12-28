// 输入法的工作线程和真的 librime(vendor/rime/rime.dll)：用临时文件夹里的几个小方案，和只有几个词的内置日文方案，
// 不读写程序的 rime 用户目录。没有下载 rime.dll 时跳过。

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workerLink } from '../components/_shared/worker-link.ts';
import type { KoffiSetup } from '../components/_shared/worker-koffi.ts';
import koffi from 'koffi';
import { ImeClient } from '../components/ime/src/client.ts';
import { codePages } from '../components/ime/src/code-page.ts';
import { hasEmoji } from '../components/ime/src/emoji.ts';
import type { CandidateSlice } from '@konkon-lab/foxpanel-sdk';
import type { ImeResult } from '../components/ime/src/protocol.ts';
import { RIME_FILES } from '../components/ime/src/rime-files.ts';
import type { RimePaths } from '../components/ime/src/rime.ts';

const DLL = fileURLToPath(new URL('../vendor/rime/rime.dll', import.meta.url));
const DATA = fileURLToPath(new URL('../vendor/rime/data/', import.meta.url));
const WORKER = fileURLToPath(new URL('../components/ime/src/worker.ts', import.meta.url));
const skip = fs.existsSync(DLL) ? false : '没有 vendor/rime/rime.dll';

// 从码位 from 起的 count 个字
const chars = (from: number, count: number): string[] => Array.from({ length: count }, (_, i) => String.fromCodePoint(from + i));
const FIRST = chars(0x4e00, 3);
const SECOND = chars(0x5000, 3);
const LONG = chars(0x5100, 250);

// 一个方案和它的词库：words 的编码均为 a，按给出的次序出候选；开关 ascii_mode 打开时字母不进输入串
function writeSchema(dir: string, id: string, words: readonly string[]): void {
  fs.writeFileSync(path.join(dir, `${id}.schema.yaml`), [
    'schema:', `  schema_id: ${id}`, `  name: ${id}`, '  version: "1"',
    'switches:', '  - name: ascii_mode', '    reset: 0',
    'engine:', '  processors: [ascii_composer, speller, selector, express_editor]', '  segmentors: [abc_segmentor, fallback_segmentor]', '  translators: [script_translator]',
    'ascii_composer:', '  switch_key: { Caps_Lock: noop }', 'speller:', '  alphabet: abcdefghijklmnopqrstuvwxyz', 'translator:', `  dictionary: ${id}`, '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, `${id}.dict.yaml`), [
    '---', `name: ${id}`, 'version: "1"', 'sort: by_weight', '...', '', ...words.map((w, i) => `${w}\ta\t${words.length - i}`), '',
  ].join('\n'));
}

// 已初始化的工作线程和它用的文件夹；fill 写入共享数据目录和用户目录
// prefix 是临时文件夹名字的开头
async function startWith(t: TestContext, fill: (shared: string, user: string) => void, prefix = 'foxpanel-rime-'): Promise<{ ime: ImeClient; paths: RimePaths }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = (name: string): string => {
    const p = path.join(root, name);
    fs.mkdirSync(p);
    return p;
  };
  const paths = { dll: DLL, shared: dir('shared'), user: dir('user'), prebuilt: dir('prebuilt'), staging: dir('build') };
  fill(paths.shared, paths.user);
  const ime = new ImeClient(workerLink(WORKER, { koffi: import.meta.resolve('koffi') } satisfies KoffiSetup), text => t.diagnostic(text));
  t.after(async () => {
    await ime.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await ime.request({ kind: 'init', paths });
  return { ime, paths };
}

// 有 first、second、long 三个方案
const fillThree = (shared: string, user: string): void => {
  fs.writeFileSync(path.join(shared, 'default.yaml'), 'config_version: "1"\nschema_list:\n  - schema: first\n  - schema: second\n  - schema: long\n');
  writeSchema(user, 'first', FIRST);
  writeSchema(user, 'second', SECOND);
  writeSchema(user, 'long', LONG);
};
const start = async (t: TestContext): Promise<ImeClient> => (await startWith(t, fillThree)).ime;

// 内置的日文方案，和组件写进用户目录的文件；词典的每张表只有几个词
const JA_TABLES: Readonly<Record<string, readonly string[]>> = {
  user: [], kana_kigou: ['ね\tne\t100'], kanjidic2: ['又\tma ta\t10'],
  mozc: ['また\tma ta\t900', 'またね\tma ta ne\t50', 'マッチョ\tma xtu tyo\t50', 'ウーマン\tu - ma nn\t50'],
  jmdict: ['マッチョ♀ウーマン\tma xtu tyo u - ma nn\t40000'],
  mozcemoji: ['👋\tma ta ne\t90000'],
};
const startJapanese = (t: TestContext): ReturnType<typeof startWith> => startWith(t, (shared, user) => {
  for (const f of ['default.yaml', 'key_bindings.yaml', 'punctuation.yaml', 'jaroomaji.schema.yaml', 'jaroomaji.dict.yaml']) fs.copyFileSync(path.join(DATA, f), path.join(shared, f));
  for (const [name, words] of Object.entries(JA_TABLES)) {
    fs.writeFileSync(path.join(shared, `jaroomaji.${name}.dict.yaml`), ['---', `name: jaroomaji.${name}`, 'version: "1"', 'sort: by_weight', '...', '', ...words, ''].join('\n'));
  }
  fs.writeFileSync(path.join(user, 'default.custom.yaml'), 'patch:\n  schema_list:\n    - schema: jaroomaji\n');
  for (const [f, text] of Object.entries(RIME_FILES)) fs.writeFileSync(path.join(user, f), text);
});

// 不在输入中的输入状态(不含上屏文字)
const IDLE = { composition: '', compositionCaret: 0, candidates: [], next: null, spellings: [], spelling: null, compositionFixed: 0 };

// 打一串键后的候选
async function type(ime: ImeClient, keys: string): Promise<string[]> {
  let texts: string[] = [];
  for (const c of keys) texts = (await ime.request({ kind: 'key', name: c === '-' ? 'minus' : c })).candidates.map(x => x.text);
  return texts;
}

test('rime：选择方案和开关；重新部署、导入词库之后(出错时同样)开关恢复为初始值，再次选择后生效；同一方案再次选择不打断输入', { skip }, async t => {
  const ime = await start(t);
  const use = (id: string, ascii: boolean): Promise<ImeResult> => ime.request({ kind: 'schema', id, switches: { ascii_mode: ascii } });
  // 打出 a 后的候选；随后清除输入
  const typed = async (): Promise<string[]> => {
    const { candidates } = await ime.request({ kind: 'key', name: 'a' });
    await ime.request({ kind: 'clear' });
    return candidates.map(c => c.text);
  };
  await use('first', false);
  assert.deepEqual(await typed(), FIRST);
  await use('second', false);
  assert.deepEqual(await typed(), SECOND);

  // 参数类型不符的导入：调用 librime 之前由 koffi 抛出
  const broken = (): Promise<unknown> => assert.rejects(ime.request({ kind: 'importDict', dict: true as unknown as string, file: '' }), /Boolean/);
  for (const reopen of [() => ime.request({ kind: 'deploy' }), broken]) {
    await use('second', true);
    assert.deepEqual(await typed(), []);
    await reopen();
    assert.notDeepEqual(await typed(), []);
    await use('second', true);
    assert.deepEqual(await typed(), []);
    await use('second', false);
    assert.deepEqual(await typed(), SECOND);
  }

  await ime.request({ kind: 'key', name: 'a' });
  assert.equal((await use('second', false)).composition, 'a');
  assert.equal((await ime.request({ kind: 'select', index: 1 })).commit, SECOND[1]);
});

test('路径含中文和韩文：进程代码页可表示时部署、打字、写用户词库均正常；无法表示时初始化失败并写明原因，线程不崩溃', { skip }, async t => {
  const NAME = 'foxpanel-用户-사용자-';
  const pages = codePages(koffi);
  if (!pages.representable(NAME, pages.current())) {
    await assert.rejects(startWith(t, fillThree, NAME), /code page \d+ cannot represent the path .*foxpanel-用户-사용자-/);
    return;
  }
  const { ime, paths } = await startWith(t, fillThree, NAME);
  await ime.request({ kind: 'schema', id: 'first', switches: { ascii_mode: false } });
  assert.deepEqual((await ime.request({ kind: 'key', name: 'a' })).candidates.map(c => c.text), FIRST);
  assert.equal((await ime.request({ kind: 'key', name: 'space' })).commit, FIRST[0]);
  assert.ok(fs.readdirSync(paths.staging).some(f => f.startsWith('first.')));
  assert.deepEqual(fs.readdirSync(paths.user).filter(f => f.endsWith('.userdb')), ['first.userdb']);
});

test('rime：候选的开头 200 个随输入状态给出，其余按序号续取；续取不改变输入状态，续取到的候选可选', { skip }, async t => {
  const ime = await start(t);
  await ime.request({ kind: 'schema', id: 'long', switches: {} });
  const { candidates, next } = await ime.request({ kind: 'key', name: 'a' });
  assert.deepEqual(candidates, LONG.slice(0, 200).map((text, index) => ({ index, text })));
  assert.equal(next, 200);
  const slice = (from: number, limit: number): Promise<CandidateSlice> => ime.request({ kind: 'slice', from, limit });
  assert.deepEqual(await slice(200, 30), { items: LONG.slice(200, 230).map((text, i) => ({ index: 200 + i, text })), next: 230 });
  // 恰好取到最后一个、超出末尾
  assert.deepEqual(await slice(230, LONG.length - 230), { items: LONG.slice(230).map((text, i) => ({ index: 230 + i, text })), next: null });
  assert.deepEqual(await slice(LONG.length, 30), { items: [], next: null });
  const picked = await ime.request({ kind: 'select', index: 240 });
  assert.deepEqual(picked, { commit: LONG[240], ...IDLE });
  assert.deepEqual(await slice(200, 30), { items: [], next: null });
});

test('日文方案：候选里没有含 emoji 的词，空格和句号上屏的是第一个候选', { skip }, async t => {
  const { ime } = await startJapanese(t);
  await ime.request({ kind: 'schema', id: 'jaroomaji', switches: {} });
  for (const [keys, first] of [['matane', 'またね'], ['maxtutyou-mann', 'マッチョウーマン']] as const) {
    const texts = await type(ime, keys);
    assert.equal(texts[0], first);
    assert.deepEqual(texts.filter(hasEmoji), []);
    assert.equal((await ime.request({ kind: 'key', name: 'space' })).commit, first);
    await type(ime, keys);
    assert.equal((await ime.request({ kind: 'char', char: '.' })).commit, `${first}。`);
  }
});

test('日文方案：光标在输入串中间时，空格确认光标之前的候选、不上屏，整个输入串转换完的那次空格才交出全部；光标移到末尾后一次交出', { skip }, async t => {
  const { ime } = await startJapanese(t);
  await ime.request({ kind: 'schema', id: 'jaroomaji', switches: {} });
  const key = (name: string): Promise<ImeResult> => ime.request({ kind: 'key', name });
  // 打出 matane，光标移到 ne 之前(Left 一次移过一个音节)
  const typed = async (): Promise<ImeResult> => {
    await type(ime, 'matane');
    return key('Left');
  };
  assert.equal((await typed()).candidates[0]?.text, 'また');
  const first = await key('space');
  assert.deepEqual([first.commit, first.composition, first.candidates[0]?.text], [null, 'またね', 'ね']);
  assert.deepEqual(await key('space'), { commit: 'またね', ...IDLE });

  await typed();
  assert.equal((await key('End')).candidates[0]?.text, 'またね');
  assert.equal((await key('space')).commit, 'またね');
});

test('日文方案：光标在输入串中间时，回车只上屏光标之前的部分，光标移到末尾后上屏全部；rime 不处理的符号上屏光标之前的部分，之后的部分仍是输入串', { skip }, async t => {
  const { ime } = await startJapanese(t);
  await ime.request({ kind: 'schema', id: 'jaroomaji', switches: {} });
  const key = (name: string): Promise<ImeResult> => ime.request({ kind: 'key', name });
  // 打出 matane，光标移到 ne 之前
  const typed = async (): Promise<void> => {
    await type(ime, 'matane');
    await key('Left');
  };
  await typed();
  assert.deepEqual(await key('Return'), { commit: 'また', ...IDLE });
  await typed();
  await key('End');
  assert.equal((await key('Return')).commit, 'またね');

  await typed();
  const symbol = await ime.request({ kind: 'char', char: '=' });
  assert.deepEqual([symbol.handled, symbol.commit, symbol.composition, symbol.candidates[0]?.text], [false, 'また', 'ね', 'ね']);
  assert.equal((await key('space')).commit, 'ね');
  // 光标在末尾或开头：全部上屏一次，没有剩余的输入串
  const all = { commit: 'またね', ...IDLE, handled: false };
  await type(ime, 'matane');
  assert.deepEqual(await ime.request({ kind: 'char', char: '=' }), all);
  await type(ime, 'matane');
  await key('Home');
  assert.deepEqual(await ime.request({ kind: 'char', char: '=' }), all);
});

test('日文方案：确认过一部分候选后，光标在未确认部分的开头时 rime 不处理的符号使整个输入串上屏，没有剩余的输入串；在未确认部分中间时之后的部分仍是输入串', { skip }, async t => {
  const { ime } = await startJapanese(t);
  await ime.request({ kind: 'schema', id: 'jaroomaji', switches: {} });
  const key = (name: string): Promise<ImeResult> => ime.request({ kind: 'key', name });
  // 打出 matanene，光标移到 mata 之后按空格：确认「また」，光标到末尾
  const confirmed = async (): Promise<void> => {
    await type(ime, 'matanene');
    await key('Left');
    await key('Left');
    const { commit, composition, compositionCaret } = await key('space');
    assert.deepEqual([commit, composition, compositionCaret], [null, 'またねね', 4]);
  };
  await confirmed();
  assert.equal((await key('Home')).compositionCaret, 2);
  assert.deepEqual(await ime.request({ kind: 'char', char: '=' }), { commit: 'またねね', ...IDLE, handled: false });

  await confirmed();
  await key('Left');
  const symbol = await ime.request({ kind: 'char', char: '=' });
  assert.deepEqual([symbol.handled, symbol.commit, symbol.composition], [false, 'またね', 'ね']);
});

test('日文方案：「_」键依次给出的标点里没有 emoji', { skip }, async t => {
  const { ime } = await startJapanese(t);
  await ime.request({ kind: 'schema', id: 'jaroomaji', switches: {} });
  const seen: (string | null)[] = [];
  for (let presses = 1; presses <= 6; presses++) {
    for (let i = 0; i < presses; i++) await ime.request({ kind: 'char', char: '_' });
    seen.push((await ime.request({ kind: 'key', name: 'space' })).commit);
  }
  assert.deepEqual(seen, ['_', '－', '～', '——', '_', '－']);
});

test('用户词库：删除含 emoji 的词，其余的词保留；无法读写的词库列出来，不影响其余的；临时文件不留下', { skip }, async t => {
  const { ime, paths } = await startJapanese(t);
  const words = path.join(paths.staging, 'words.txt');
  fs.writeFileSync(words, '👋\tma ta ne\t9\n1️⃣\tma ta ne\t5\n俣ね\tma ta ne\t3\nマッチョ♀ウーマン\tma xtu tyo u - ma nn\t2\n');
  assert.equal(await ime.request({ kind: 'importDict', dict: 'jaroomaji', file: words }), 4);
  fs.rmSync(words);
  const use = (): Promise<ImeResult> => ime.request({ kind: 'schema', id: 'jaroomaji', switches: {} });
  await use();
  assert.equal((await type(ime, 'matane'))[0], '👋');

  // 名字排在前面的一个词库无法打开：它的位置上是一个文件
  fs.writeFileSync(path.join(paths.user, 'broken.userdb'), '');
  assert.deepEqual(await ime.request({ kind: 'dropEmoji' }), { count: 3, failed: ['broken'] });
  fs.rmSync(path.join(paths.user, 'broken.userdb'));
  assert.deepEqual(await ime.request({ kind: 'dropEmoji' }), { count: 0, failed: [] });
  assert.deepEqual(fs.readdirSync(paths.staging).filter(f => f.endsWith('.txt')), []);
  await use();
  const texts = await type(ime, 'matane');
  assert.equal(texts[0], '俣ね');
  assert.deepEqual(texts.filter(hasEmoji), []);
});

test('用户词库的导出和导入：选过的词连同次数导出，导入的词和选过的词排在候选的前面，以负的次数导入即删除；导出之后是新会话；词库不存在时失败', { skip }, async t => {
  const { ime, paths } = await startWith(t, fillThree);
  const use = (): Promise<ImeResult> => ime.request({ kind: 'schema', id: 'first', switches: {} });
  const file = path.join(paths.staging, 'words.txt');
  // 导出的各条(不含说明)
  const exported = async (): Promise<string[]> => {
    const count = await ime.request({ kind: 'exportDict', dict: 'first', file });
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line && !line.startsWith('#'));
    assert.equal(count, lines.length);
    await use();
    return lines;
  };
  const load = async (text: string): Promise<number> => {
    fs.writeFileSync(file, text);
    const count = await ime.request({ kind: 'importDict', dict: 'first', file });
    await use();
    return count;
  };

  await use();
  for (const index of [1, 0]) {
    await ime.request({ kind: 'key', name: 'a' });
    assert.equal((await ime.request({ kind: 'select', index })).commit, FIRST[1]);
  }
  await ime.request({ kind: 'key', name: 'a' });
  assert.deepEqual(await exported(), [`${FIRST[1]}\ta\t2`]);
  // 导出时会话关闭：之前的输入串不存在
  assert.equal((await ime.request({ kind: 'key', name: 'End' })).composition, '');

  assert.equal(await load('新\ta\t5\n'), 1);
  assert.deepEqual((await type(ime, 'a')).slice(0, 2).sort(), ['新', FIRST[1]].sort());
  await ime.request({ kind: 'clear' });
  assert.deepEqual((await exported()).sort(), [`${FIRST[1]}\ta\t2`, '新\ta\t5'].sort());
  assert.equal(await load(`新\ta\t-1\n${FIRST[1]}\ta\t-1\n`), 2);
  assert.deepEqual(await type(ime, 'a'), FIRST);
  await ime.request({ kind: 'clear' });
  assert.deepEqual(await exported(), []);
  assert.equal(await ime.request({ kind: 'exportDict', dict: 'nothing', file }), -1);
});

test('写进用户目录的日文词典表：内置词典的各张表，仅少 jaroomaji.mozcemoji', { skip }, () => {
  const tables = (text: string): string[] => [...text.matchAll(/^ {2}- (\S+)/gm)].map(m => m[1] ?? '');
  const builtIn = tables(fs.readFileSync(path.join(DATA, 'jaroomaji.dict.yaml'), 'utf8'));
  assert.deepEqual(tables(RIME_FILES['jaroomaji.dict.yaml'] ?? ''), builtIn.filter(name => name !== 'jaroomaji.mozcemoji'));
  assert.ok(builtIn.includes('jaroomaji.mozcemoji'));
});
