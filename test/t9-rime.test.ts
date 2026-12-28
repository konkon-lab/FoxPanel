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
  // 读音写作 nue 的词(ü 未写作 v)；读音与按下的键字母相同的词(rime 不给这样的候选写注释)
  '甜虐\ttian nue\t50', '虐\tnue\t40', '天女\ttian nv\t30', '打\tda\t20', '发\tfa\t10', '大妈\tda ma\t9', '妈\tma\t8',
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

test('九宫格拼音：词库里读音写作 nue 的词，输入串显示为 nüe、读法为 nve；固定为 nve 后仍在候选中', { skip }, async t => {
  const ime = await start(t);
  const r = await type(ime, 'tgammtd');
  assert.deepEqual([r.composition, texts(r)[0]], ['tian nüe', '甜虐']);
  const tian = await ime.request({ kind: 'spell', index: r.spellings.indexOf('tian') });
  assert.deepEqual(shown(tian), ['tian nüe', 4, ['nve'], 0]);
  const nve = await ime.request({ kind: 'spell', index: 0 });
  assert.deepEqual(shown(nve), ['tian nüe', 8, [], null]);
  assert.equal(texts(nve)[0], '甜虐');
});

test('九宫格拼音：首选的读音与按下的键字母相同时，该读法仍标为正在使用', { skip }, async t => {
  const ime = await start(t);
  const da = await type(ime, 'da');
  assert.deepEqual([shown(da), texts(da)[0]], [['da', 0, ['da', 'fa'], 0], '打']);
  const dama = await type(ime, 'ma');
  assert.deepEqual([shown(dama), texts(dama)[0]], [['da ma', 0, ['da', 'fa'], 0], '大妈']);
  // 固定后的输入串同样显示，已固定的长度照常给出
  assert.deepEqual(shown(await ime.request({ kind: 'spell', index: 0 })).slice(0, 2), ['da ma', 2]);
});

test('九宫格拼音：选过一个候选后退格撤销，读法不保留后一段的；已固定的音节前面有未固定的音节时，已固定的长度为 0', { skip }, async t => {
  const ime = await start(t);
  const pick = (r: ImeResult, text: string): Promise<ImeResult> => ime.request({ kind: 'select', index: r.candidates.find(c => c.text === text)?.index ?? assert.fail(`没有 ${text}`) });
  const back = (): Promise<ImeResult> => ime.request({ kind: 'key', name: 'BackSpace' });
  const second = await pick(await type(ime, 'mggam'), '你');
  assert.deepEqual([second.composition, second.spellings], ['你hao', ['hao', 'gan', 'gao', 'han']]);
  // 撤销后候选回到整串的，读法不是第二个音节的
  const undone = await back();
  assert.equal(texts(undone)[0], '你好');
  assert.notDeepEqual(undone.spellings, second.spellings);
  assert.ok(undone.spellings.length === 0 || undone.spellings.includes('ni'), undone.spellings.join(' '));
  await ime.request({ kind: 'clear' });

  // 选「你」后固定第二个音节，再撤销选词：mi 未固定，已固定的长度为 0
  const fixed = await pick(await type(ime, 'mggam'), '你');
  const han = await ime.request({ kind: 'spell', index: fixed.spellings.indexOf('han') });
  assert.deepEqual([han.composition, han.compositionFixed], ['你han', 4]);
  assert.equal((await back()).compositionFixed, 0);
});

test('九宫格拼音：输入串末尾的音节已固定时，分词键不上屏、不改变输入，随后的按键接在其后', { skip }, async t => {
  const ime = await start(t);
  await type(ime, 'mg');
  const mi = await ime.request({ kind: 'spell', index: 1 });
  assert.deepEqual(shown(mi).slice(0, 2), ['mi', 2]);
  const kept = await ime.request({ kind: 'char', char: "'" });
  assert.deepEqual([kept.handled, kept.commit, kept.composition, kept.compositionFixed], [true, null, 'mi', 2]);
  const han = await type(ime, 'gam');
  assert.deepEqual([shown(han), texts(han)[0]], [['mi han', 2, ['han', 'gan', 'gao', 'hao'], 0], '密函']);
  // 未固定时分词键仍分开音节
  await ime.request({ kind: 'clear' });
  await type(ime, 'mg');
  const split = await ime.request({ kind: 'char', char: "'" });
  assert.deepEqual([split.handled, split.commit, split.composition], [true, null, "ni'"]);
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
