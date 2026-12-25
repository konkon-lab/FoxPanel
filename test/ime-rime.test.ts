// 输入法的工作线程和真的 librime(vendor/rime/rime.dll)：用临时文件夹里只有几个词的内置日文方案，不读写程序的 rime 用户目录。
// 没有下载 rime.dll 时跳过。

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workerLink } from '../components/_shared/worker-link.ts';
import type { KoffiSetup } from '../components/_shared/worker-koffi.ts';
import { ImeClient } from '../components/ime/src/client.ts';
import { hasEmoji } from '../components/ime/src/emoji.ts';
import { RIME_FILES } from '../components/ime/src/rime-files.ts';
import type { RimePaths } from '../components/ime/src/rime.ts';

const DLL = fileURLToPath(new URL('../vendor/rime/rime.dll', import.meta.url));
const DATA = fileURLToPath(new URL('../vendor/rime/data/', import.meta.url));
const WORKER = fileURLToPath(new URL('../components/ime/src/worker.ts', import.meta.url));
const skip = fs.existsSync(DLL) ? false : '没有 vendor/rime/rime.dll';

// 日文词典的每张表里的词
const JA_TABLES: Readonly<Record<string, readonly string[]>> = {
  user: [], kana_kigou: ['ね\tne\t100'], kanjidic2: ['又\tma ta\t10'],
  mozc: ['また\tma ta\t900', 'またね\tma ta ne\t50', 'マッチョ\tma xtu tyo\t50', 'ウーマン\tu - ma nn\t50'],
  jmdict: ['マッチョ♀ウーマン\tma xtu tyo u - ma nn\t40000'],
  mozcemoji: ['👋\tma ta ne\t90000'],
};

// 已初始化的工作线程和它用的文件夹：内置的日文方案，和组件写进用户目录的文件；选着日文方案
async function start(t: TestContext): Promise<{ ime: ImeClient; paths: RimePaths }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-rime-'));   // 名字只用 ASCII：系统代码页无法表示的字符会使 librime 崩溃
  const dir = (name: string): string => {
    const p = path.join(root, name);
    fs.mkdirSync(p);
    return p;
  };
  const paths = { dll: DLL, shared: dir('shared'), user: dir('user'), prebuilt: dir('prebuilt'), staging: dir('build') };
  for (const f of ['default.yaml', 'key_bindings.yaml', 'punctuation.yaml', 'jaroomaji.schema.yaml', 'jaroomaji.dict.yaml']) fs.copyFileSync(path.join(DATA, f), path.join(paths.shared, f));
  for (const [name, words] of Object.entries(JA_TABLES)) {
    fs.writeFileSync(path.join(paths.shared, `jaroomaji.${name}.dict.yaml`), ['---', `name: jaroomaji.${name}`, 'version: "1"', 'sort: by_weight', '...', '', ...words, ''].join('\n'));
  }
  fs.writeFileSync(path.join(paths.user, 'default.custom.yaml'), 'patch:\n  schema_list:\n    - schema: jaroomaji\n');
  for (const [f, text] of Object.entries(RIME_FILES)) fs.writeFileSync(path.join(paths.user, f), text);
  const ime = new ImeClient(workerLink(WORKER, { koffi: import.meta.resolve('koffi') } satisfies KoffiSetup), text => t.diagnostic(text));
  t.after(async () => {
    await ime.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await ime.request({ kind: 'init', paths, schema: 'jaroomaji', switches: {} });
  return { ime, paths };
}

// 打一串键后的候选
async function type(ime: ImeClient, keys: string): Promise<string[]> {
  let texts: string[] = [];
  for (const c of keys) texts = (await ime.request({ kind: 'key', name: c === '-' ? 'minus' : c })).candidates.map(x => x.text);
  return texts;
}

test('日文方案：候选里没有含 emoji 的词，空格和句号上屏的是第一个候选', { skip }, async t => {
  const { ime } = await start(t);
  for (const [keys, first] of [['matane', 'またね'], ['maxtutyou-mann', 'マッチョウーマン']] as const) {
    const texts = await type(ime, keys);
    assert.equal(texts[0], first);
    assert.deepEqual(texts.filter(hasEmoji), []);
    assert.equal((await ime.request({ kind: 'key', name: 'space' })).commit, first);
    await type(ime, keys);
    assert.equal((await ime.request({ kind: 'char', char: '.' })).commit, `${first}。`);
  }
});

test('日文方案：「_」键依次给出的标点里没有 emoji', { skip }, async t => {
  const { ime } = await start(t);
  const seen: (string | null)[] = [];
  for (let presses = 1; presses <= 6; presses++) {
    for (let i = 0; i < presses; i++) await ime.request({ kind: 'char', char: '_' });
    seen.push((await ime.request({ kind: 'key', name: 'space' })).commit);
  }
  assert.deepEqual(seen, ['_', '－', '～', '——', '_', '－']);
});

test('用户词库：删除含 emoji 的词，其余的词和选着的方案保留；无法读写的词库列出来，不影响其余的；临时文件不留下', { skip }, async t => {
  const { ime, paths } = await start(t);
  const words = path.join(paths.staging, 'words.txt');
  fs.writeFileSync(words, '👋\tma ta ne\t9\n1️⃣\tma ta ne\t5\n俣ね\tma ta ne\t3\nマッチョ♀ウーマン\tma xtu tyo u - ma nn\t2\n');
  assert.equal(await ime.importDict('jaroomaji', words), 4);
  fs.rmSync(words);
  assert.equal((await type(ime, 'matane'))[0], '👋');

  // 名字排在前面的一个词库无法打开：它的位置上是一个文件
  fs.writeFileSync(path.join(paths.user, 'broken.userdb'), '');
  assert.deepEqual(await ime.dropEmoji(), { count: 3, failed: ['broken'] });
  fs.rmSync(path.join(paths.user, 'broken.userdb'));
  assert.deepEqual(await ime.dropEmoji(), { count: 0, failed: [] });
  assert.deepEqual(fs.readdirSync(paths.staging).filter(f => f.endsWith('.txt')), []);
  const texts = await type(ime, 'matane');
  assert.equal(texts[0], '俣ね');
  assert.deepEqual(texts.filter(hasEmoji), []);
});

test('写进用户目录的日文词典表：内置词典的各张表，仅少 jaroomaji.mozcemoji', { skip }, () => {
  const tables = (text: string): string[] => [...text.matchAll(/^ {2}- (\S+)/gm)].map(m => m[1] ?? '');
  const builtIn = tables(fs.readFileSync(path.join(DATA, 'jaroomaji.dict.yaml'), 'utf8'));
  assert.deepEqual(tables(RIME_FILES['jaroomaji.dict.yaml'] ?? ''), builtIn.filter(name => name !== 'jaroomaji.mozcemoji'));
  assert.ok(builtIn.includes('jaroomaji.mozcemoji'));
});
