// 九宫格拼音的方案和真的 librime(vendor/rime/rime.dll)：方案文件和 Lua 取自 components/lang-t9，词库是临时文件夹里只有几个词的 clover。
// 输入串显示成拼音、可选读法、选用读法后的候选、退格恢复已固定的音节。没有下载 rime.dll 时跳过。

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workerLink } from '../components/_shared/worker-link.ts';
import type { KoffiSetup } from '../components/_shared/worker-koffi.ts';
import { ImeClient } from '../components/ime/src/client.ts';
import type { ImeResult } from '../components/ime/src/protocol.ts';

const DLL = fileURLToPath(new URL('../vendor/rime/rime.dll', import.meta.url));
const DATA = fileURLToPath(new URL('../vendor/rime/data/', import.meta.url));
const LANG = fileURLToPath(new URL('../components/lang-t9/rime/', import.meta.url));
const WORKER = fileURLToPath(new URL('../components/ime/src/worker.ts', import.meta.url));
const skip = fs.existsSync(DLL) ? false : '没有 vendor/rime/rime.dll';

// 词库：词\t读音\t权重，权重大的排在前面
const WORDS = [
  '你好\tni hao\t900', '你\tni\t800', '米\tmi\t700', '密函\tmi han\t600', '米糕\tmi gao\t500', '蜜柑\tmi gan\t400',
  '好\thao\t300', '糕\tgao\t200', '函\than\t100', '柑\tgan\t90', '女\tnv\t80', '西安\txi an\t70', '先\txian\t60',
];

const CLOVER_SCHEMA = [
  'schema:', '  schema_id: clover', '  name: clover', '  version: "1"',
  'engine:', '  processors: [speller, selector, express_editor]', '  segmentors: [abc_segmentor, fallback_segmentor]', '  translators: [script_translator]',
  'speller:', '  alphabet: abcdefghijklmnopqrstuvwxyz', 'translator:', '  dictionary: clover', '',
].join('\n');

// 已选定九宫格拼音的工作线程
async function start(t: TestContext): Promise<ImeClient> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-t9-'));
  const dir = (name: string): string => {
    const p = path.join(root, name);
    fs.mkdirSync(p);
    return p;
  };
  const paths = { dll: DLL, shared: dir('shared'), user: dir('user'), prebuilt: dir('prebuilt'), staging: dir('build') };
  for (const f of ['default.yaml', 'key_bindings.yaml', 'punctuation.yaml']) fs.copyFileSync(path.join(DATA, f), path.join(paths.shared, f));
  fs.cpSync(path.join(DATA, 'opencc'), path.join(paths.shared, 'opencc'), { recursive: true });
  fs.writeFileSync(path.join(paths.shared, 'clover.schema.yaml'), CLOVER_SCHEMA);
  fs.writeFileSync(path.join(paths.shared, 'clover.dict.yaml'), ['---', 'name: clover', 'version: "1"', 'sort: by_weight', '...', '', ...WORDS, ''].join('\n'));
  fs.cpSync(LANG, paths.user, { recursive: true });
  fs.writeFileSync(path.join(paths.user, 'default.custom.yaml'), 'patch:\n  schema_list:\n    - schema: t9_pinyin\n    - schema: clover\n');
  const ime = new ImeClient(workerLink(WORKER, { koffi: import.meta.resolve('koffi') } satisfies KoffiSetup), text => t.diagnostic(text));
  t.after(async () => {
    await ime.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await ime.request({ kind: 'init', paths });
  await ime.request({ kind: 'schema', id: 't9_pinyin', switches: { zh_simp_s2t: false } });
  return ime;
}

// 依次按键，返回最后的输入状态
async function type(ime: ImeClient, keys: string): Promise<ImeResult> {
  let last: ImeResult | null = null;
  for (const c of keys) last = await ime.request({ kind: 'key', name: c === "'" ? 'apostrophe' : c });
  return last ?? assert.fail('没有按键');
}

const texts = (r: ImeResult): string[] => r.candidates.map(c => c.text);
// 输入串、已固定部分的长度、可选读法、正在使用的读法
const shown = (r: ImeResult): [string, number, string[], number | null] => [r.composition, r.compositionFixed, r.spellings, r.spelling];

test('九宫格拼音：输入串显示首选的读音，可选读法为第一个音节的按键能拼出的全部音节，正在使用的排在最前', { skip }, async t => {
  const ime = await start(t);
  const r = await type(ime, 'mggam');
  assert.deepEqual(shown(r), ['ni hao', 0, ['ni', 'mi'], 0]);
  assert.equal(texts(r)[0], '你好');
  // 只打了一个键、没有恰好拼出的音节时不列读法
  await ime.request({ kind: 'clear' });
  assert.deepEqual((await type(ime, 'g')).spellings, []);
  // 输入结束后没有读法
  await type(ime, 'a');
  assert.deepEqual(shown(await ime.request({ kind: 'clear' })), ['', 0, [], null]);
});

test('九宫格拼音：选用读法后该音节固定，候选只保留读音相符的字词，随后列出下一个音节的读法；序号不在读法里时输入保持不变', { skip }, async t => {
  const ime = await start(t);
  await type(ime, 'mggam');
  const mi = await ime.request({ kind: 'spell', index: 1 });
  assert.deepEqual(shown(mi), ['mi han', 2, ['han', 'gan', 'gao', 'hao'], 0]);
  assert.deepEqual(texts(mi).slice(0, 3), ['密函', '米糕', '蜜柑']);
  assert.ok(!texts(mi).some(text => text.includes('你')));
  assert.deepEqual(shown(await ime.request({ kind: 'spell', index: 9 })), shown(mi));
  const gao = await ime.request({ kind: 'spell', index: 2 });
  assert.deepEqual(shown(gao), ['mi gao', 6, [], null]);
  assert.equal(texts(gao)[0], '米糕');
  assert.equal((await ime.request({ kind: 'key', name: 'space' })).commit, '米糕');
});

test('九宫格拼音：固定读法后继续按键，输入串接在已固定的音节之后；退格逐个删除按键，删到已固定的音节时将其恢复为按键', { skip }, async t => {
  const ime = await start(t);
  await type(ime, 'mg');
  assert.deepEqual(shown(await ime.request({ kind: 'spell', index: 1 })), ['mi', 2, [], null]);
  assert.deepEqual(shown(await type(ime, 'gam')), ['mi han', 2, ['han', 'gan', 'gao', 'hao'], 0]);
  const back = (): Promise<ImeResult> => ime.request({ kind: 'key', name: 'BackSpace' });
  await back();
  await back();
  assert.deepEqual(shown(await back()).slice(0, 2), ['mi', 2]);
  // 再退格：mi 恢复为按键 6、4，读法重新可选
  assert.deepEqual(shown(await back()), ['ni', 0, ['ni', 'mi'], 0]);
  assert.deepEqual(shown(await back()).slice(0, 2), ['n', 0]);
  assert.equal((await back()).composition, '');
});

test('九宫格拼音：分词键分开的音节各自列读法，选用时分词键并入固定的音节；nv 显示成 nü', { skip }, async t => {
  const ime = await start(t);
  const r = await type(ime, "wg'am");
  assert.deepEqual([r.composition, r.spellings, texts(r)[0]], ["xi'an", ['xi', 'yi', 'zi'], '西安']);
  const xi = await ime.request({ kind: 'spell', index: 0 });
  assert.deepEqual(shown(xi), ['xi an', 2, ['an', 'ao', 'bo'], 0]);
  await ime.request({ kind: 'clear' });
  const nv = await type(ime, 'mt');
  assert.deepEqual([nv.composition, nv.spellings, texts(nv)[0]], ['nü', ['nv', 'mu', 'nu', 'ou'], '女']);
});
