import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { reactive, watch } from 'vue';
import type { CandidateItem, KeyboardState } from '@konkon-lab/foxpanel-sdk';
import { CandidateBook, type ReadCandidates } from '../components/candidates/src/book.ts';
import { bookOf, countFit, fontKey, inputLang } from '../components/candidates/src/ui.ts';
import { EMPTY_KEYBOARD } from '../components/ime/src/empty.ts';
import { applySnapshot } from '../src/panel/relay.ts';

// 一排子元素：[起点, 长度]
const strip = (room: number, items: [number, number][], axis: 'x' | 'y'): HTMLElement => ({
  clientWidth: room, clientHeight: room,
  children: items.map(([at, size]) => (axis === 'x' ? { offsetLeft: at, offsetWidth: size } : { offsetTop: at, offsetHeight: size })),
}) as unknown as HTMLElement;

// 标识从 from 到 to(不含)的候选，文字是标识
const words = (from: number, to: number): CandidateItem[] => Array.from({ length: to - from }, (_, i) => ({ index: from + i, text: String(from + i) }));
// 供候选已完整提供的目录使用：不应续取
const never: ReadCandidates = () => assert.fail('不该续取');

test('候选栏：仅统计可完整容纳的候选，遇到第一个无法容纳的即停止', () => {
  assert.equal(countFit(strip(100, [[0, 40], [46, 40], [92, 40]], 'x'), 'x'), 2);
  assert.equal(countFit(strip(100, [[0, 50], [50, 50]], 'x'), 'x'), 2);
  assert.equal(countFit(strip(100, [[0, 120], [0, 10]], 'x'), 'x'), 0);
  assert.equal(countFit(strip(100, [], 'x'), 'x'), 0);
  // 展开页按行排：超出底边的那一行起都不算
  assert.equal(countFit(strip(110, [[0, 52], [0, 52], [60, 52], [60, 52]], 'y'), 'y'), 2);
});

test('翻页：按当前页可容纳的数量向后翻页，不超出末尾，向前翻至已翻过的起点；候选栏的一行和展开后的一页分别记录', async () => {
  const book = new CandidateBook(words(0, 12), null, never);
  const row = book.row;
  row.fit = 5;
  assert.deepEqual([row.turned, book.hasNext(row)], [false, true]);
  await book.turn(row, 1);
  assert.equal(row.start, 5);
  await book.turn(row, 1);
  assert.equal(row.start, 10);
  row.fit = 2;
  assert.equal(book.hasNext(row), false);
  await book.turn(row, 1);
  assert.equal(row.start, 10);
  await book.turn(row, -1);
  assert.equal(row.start, 5);
  await book.turn(row, -1);
  await book.turn(row, -1);
  assert.deepEqual([row.start, row.turned], [0, false]);
  // 尚未测得一行可容纳数量时每次翻一个
  row.fit = 0;
  await book.turn(row, 1);
  assert.equal(row.start, 1);
  assert.equal(book.page.start, 0);
  book.page.fit = 4;
  await book.turn(book.page, 1);
  await book.turn(book.page, 1);
  assert.deepEqual([book.page.start, row.start], [8, 1]);
  book.page.rewind();
  assert.deepEqual([book.page.start, book.page.turned, row.start], [0, false, 1]);
});

test('续取：翻到已有候选末尾时向后续取一页的数量并追加后翻页，每页按实际可容纳数量追加；取尽后不再续取', async () => {
  const all = words(0, 86);
  const reads: [number, number][] = [];
  const book = new CandidateBook(all.slice(0, 20), 19, (after, limit) => {
    reads.push([after, limit]);
    const part = all.slice(after + 1, after + 1 + limit);
    return Promise.resolve({ items: part, next: after + limit + 1 < all.length ? after + limit : null });
  });
  const page = book.page;
  page.fit = 35;
  assert.deepEqual([book.open, book.hasNext(page)], [true, true]);
  await book.turn(page, 1);
  assert.deepEqual([page.start, book.items.length, book.open], [35, 55, true]);
  page.fit = 42;
  await book.turn(page, 1);
  assert.deepEqual([page.start, book.items.length, book.open], [77, 86, false]);
  assert.deepEqual(reads, [[19, 35], [54, 42]]);
  assert.deepEqual(book.items, all);
  page.fit = 9;
  assert.equal(book.hasNext(page), false);
  await book.turn(page, 1);
  assert.deepEqual([page.start, reads.length], [77, 2]);
  await book.turn(page, -1);
  assert.equal(page.start, 35);
  await book.turn(page, -1);
  assert.equal(page.start, 0);
  assert.equal(book.row.start, 0);
});

test('续取：续取进行中再次请求时等待同一次结果；位置未前进的结果视为已取尽', async () => {
  let calls = 0;
  const book = new CandidateBook([{ index: 0, text: '你' }], 0, () => {
    calls++;
    return Promise.resolve({ items: [{ index: 1, text: '拟' }], next: 0 });
  });
  await Promise.all([book.extend(5), book.extend(5)]);
  assert.equal(calls, 1);
  assert.deepEqual(book.items.map(c => c.text), ['你', '拟']);
  assert.equal(book.open, false);
  await book.extend(5);
  assert.equal(calls, 1);
  // 状态里给的开头一段不被改动
  const given = words(0, 3);
  const grown = new CandidateBook(given, 2, () => Promise.resolve({ items: words(3, 5), next: null }));
  await grown.extend(2);
  assert.deepEqual([given.length, grown.items.length], [3, 5]);
});

test('候选栏：候选或续取位置变化时更换目录，输入语言或界面语言变化时需重新测量；仅文字变化时均不更新', () => {
  const pack = { ...EMPTY_KEYBOARD.pack, id: 'zh', lang: 'zh-Hans' };
  const base: KeyboardState = {
    ...EMPTY_KEYBOARD, lang: 'zh', packs: [pack], pack, mode: { id: 'simplified', label: '简体' },
    composition: 'ni', candidates: [{ index: 0, text: '你' }, { index: 1, text: '尼' }],
  };
  // 宿主每次推来的都是结构化克隆出来的新对象
  const kb = reactive<KeyboardState>(structuredClone(base));
  let books = 0;
  let fonts = 0;
  const stops = [
    watch(() => bookOf(kb, never), () => { books++; }, { flush: 'sync' }),
    watch(() => fontKey(kb), () => { fonts++; }, { flush: 'sync' }),
  ];
  // 推送一次状态，返回 [目录是否更换, 是否需要重新测量]
  const changes = (change: Partial<KeyboardState>): [boolean, boolean] => {
    const before = [books, fonts] as const;
    applySnapshot(kb, structuredClone({ ...base, ...change }));
    return [books > before[0], fonts > before[1]];
  };

  assert.deepEqual(changes({}), [false, false]);
  assert.deepEqual(changes({ text: 'abc', caret: 3, selStart: 3, selEnd: 3 }), [false, false]);
  assert.deepEqual(changes({ dictating: true, dictation: '你好' }), [false, false]);
  // 界面语言：输入语言无专用字体时候选采用界面语言的字体
  assert.deepEqual(changes({ uiLang: 'ja' }), [false, true]);
  assert.deepEqual(changes({ uiLang: 'ja', text: 'abc' }), [false, false]);
  // 输入语言：模式自己的，没有时是语言包的
  assert.deepEqual(changes({ uiLang: 'ja', mode: { id: 'traditional', label: '繁体', lang: 'zh-Hant' } }), [false, true]);
  const en = { ...pack, id: 'en', lang: 'en' };
  const english = { uiLang: 'ja', lang: 'en', packs: [pack, en], pack: en } satisfies Partial<KeyboardState>;
  assert.deepEqual(changes(english), [false, true]);
  assert.deepEqual(changes({ ...english, candidates: [{ index: 0, text: '你' }] }), [true, false]);
  assert.deepEqual(changes({ ...english, candidates: [{ index: 0, text: '你' }], candidatesNext: 0 }), [true, false]);
  for (const stop of stops) stop();
});

test('候选栏：输入语言是模式自己的，没有时是语言包的；没有输入状态时是 und', () => {
  const pack = { ...EMPTY_KEYBOARD.pack, id: 'zh', lang: 'zh-Hans' };
  assert.equal(inputLang({ pack, mode: { id: 'simplified', label: '简体' } }), 'zh-Hans');
  assert.equal(inputLang({ pack, mode: { id: 'traditional', label: '繁体', lang: 'zh-Hant' } }), 'zh-Hant');
  assert.equal(inputLang(EMPTY_KEYBOARD), 'und');
});

// 源码里组件模板的根元素那一行(模板里第一个标签)
function rootTag(file: string): string {
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'components', file), 'utf8');
  return /<template>\s*(<[^>]+>)/.exec(source)?.[1] ?? assert.fail(`${file} 里没有模板`);
}

test('候选栏、展开的候选、输入框：各自把输入语言写进自己根元素的 lang(字形跟输入语言)，宿主不替它们设', () => {
  assert.equal(rootTag('candidates/src/Bar.vue'), '<div class="bar card" :lang="inputLang(kb)">');
  assert.equal(rootTag('candidates/src/More.vue'), '<div class="more card" :lang="inputLang(kb)">');
  assert.equal(rootTag('textfield/src/TextField.vue'), '<div class="field card" :lang="kb.mode.lang ?? kb.pack.lang">');
  // 页面宿主只给根元素和弹层设界面语言，不读输入状态
  const source = (name: string): string => fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'panel', name), 'utf8');
  assert.match(source('look.ts'), /el\.lang = look\.locale;/);
  assert.deepEqual(['look.ts', 'main.ts'].map(name => [...source(name).matchAll(/\.lang = /g)].length), [2, 0]);
});
