import { FakeElement } from './vue-dom.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick, reactive, watch } from 'vue';
import type { CandidateItem, ImePack, KbService, KeyboardState, OverlayOptions, PageServices } from '@konkon-lab/foxpanel-sdk';
import { barHeight, pushLevel, secondsLeft } from '../components/_shared/wave.ts';
import { CandidateBook, type ReadCandidates } from '../components/candidates/src/book.ts';
import { bookOf, countFit, fontKey, predicting, speechOf } from '../components/candidates/src/ui.ts';
import { EMPTY_KEYBOARD } from '../components/ime/src/empty.ts';
import { applySnapshot } from '../src/panel/relay.ts';
import { loadPage, type Parts } from './component-context.ts';

const { default: candidates } = await import('../components/candidates/src/page.ts');
const { default: textField } = await import('../components/textfield/src/page.ts');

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

test('续取：续取进行中再次请求时等待同一次结果，不改动状态里的候选', async () => {
  let calls = 0;
  const book = new CandidateBook([{ index: 0, text: '你' }], 0, () => {
    calls++;
    return Promise.resolve({ items: [{ index: 1, text: '拟' }], next: 1 });
  });
  await Promise.all([book.extend(5), book.extend(5)]);
  assert.deepEqual([calls, book.open], [1, true]);
  assert.deepEqual(book.items.map(c => c.text), ['你', '拟']);
  // 状态里给的开头一段不被改动
  const given = words(0, 3);
  const grown = new CandidateBook(given, 2, () => Promise.resolve({ items: words(3, 5), next: null }));
  await grown.extend(2);
  assert.deepEqual([given.length, grown.items.length], [3, 5]);
});

test('候选栏：候选或续取位置变化时更换目录，输入语言或界面语言变化时需重新测量；仅文字变化时均不更新', () => {
  const pack = { ...EMPTY_KEYBOARD.pack, id: 'zh', lang: 'zh-Hans' };
  const base: KeyboardState = {
    ...EMPTY_KEYBOARD, lang: 'zh', packs: [pack], pack, mode: { id: 'simplified', label: '简体', key: '简', lang: 'zh-Hans' },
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
  // 输入语言：当前模式的
  assert.deepEqual(changes({ uiLang: 'ja', mode: { id: 'traditional', label: '繁体', key: '繁', lang: 'zh-Hant' } }), [false, true]);
  const en: ImePack = { ...pack, id: 'en', lang: 'en', modes: [{ id: 'word', label: 'Word', key: 'W', lang: 'en' }] };
  const english = { uiLang: 'ja', lang: 'en', packs: [pack, en], pack: en, mode: en.modes[0]! } satisfies Partial<KeyboardState>;
  assert.deepEqual(changes(english), [false, true]);
  assert.deepEqual(changes({ ...english, candidates: [{ index: 0, text: '你' }] }), [true, false]);
  assert.deepEqual(changes({ ...english, candidates: [{ index: 0, text: '你' }], candidatesNext: 0 }), [true, false]);
  for (const stop of stops) stop();
});

test('候选栏、展开的候选、输入框：根元素的 lang 为当前模式的文字语言，随模式变化，与界面语言无关；展开的候选覆盖外壳主体，点击空白处不关闭', async t => {
  const pack = { ...EMPTY_KEYBOARD.pack, id: 'zh', lang: 'zh-Hans' };
  const state = reactive<KeyboardState>({
    ...EMPTY_KEYBOARD, uiLang: 'en', lang: 'zh', packs: [pack], pack, mode: { id: 'simplified', label: '简体', key: '简', lang: 'zh-Hans' }, candidates: words(0, 2),
  });
  const slots = { bar: new FakeElement('div'), field: new FakeElement('div'), more: new FakeElement('div') };
  const opened: (OverlayOptions | undefined)[] = [];
  let cleanup: (() => void) | void;
  const provided: Parts<PageServices> = {
    kb: { state, act: () => assert.fail('没有按键') },
    i18n: { locale: 'en' },
    overlay: { open: (render, options) => {
      opened.push(options);
      cleanup = render(slots.more as unknown as HTMLElement, () => undefined);
      return () => { cleanup?.(); };
    } },
  };
  const slot = (el: FakeElement): Parts<PageServices> => ({ slot: { mount: render => render(el as unknown as HTMLElement) ?? (() => undefined) } });
  await loadPage(t, candidates, slot(slots.bar), { provided });
  await loadPage(t, textField, slot(slots.field), { provided });
  const toggle = async (): Promise<void> => {
    slots.bar.byClass('toggle')[0]?.fire('mousedown');
    await nextTick();
  };
  const langs = (): unknown[] => ['bar', 'more', 'field'].map(name => Object.values(slots).flatMap(el => el.byClass(name)).map(el => el.attrs.get('lang')));
  assert.deepEqual([langs(), opened], [[['zh-Hans'], [], ['zh-Hans']], []]);
  await toggle();
  assert.deepEqual([langs(), opened], [[['zh-Hans'], ['zh-Hans'], ['zh-Hans']], [{ cover: 'body', dismiss: false }]]);
  state.mode = { id: 'traditional', label: '繁体', key: '繁', lang: 'zh-Hant' };
  await nextTick();
  assert.deepEqual(langs(), [['zh-Hant'], ['zh-Hant'], ['zh-Hant']]);
  await toggle();
  assert.deepEqual([langs(), opened.length], [[['zh-Hant'], [], ['zh-Hant']], 1]);
});

test('输入框：输入串在光标前后各一段，其中读法已固定的部分加粗；没有已固定的部分时不加粗', async t => {
  // 光标在 caret 处的输入框：状态，和两段各自的文字及其中加粗的部分
  const mount = async (caret: number): Promise<{ state: KeyboardState; shown(): [string, string[]][] }> => {
    const state = reactive<KeyboardState>({ ...EMPTY_KEYBOARD, composition: 'mi han', compositionCaret: caret, compositionFixed: 2 });
    const field = new FakeElement('div');
    await loadPage(t, textField, { slot: { mount: render => render(field as unknown as HTMLElement) ?? (() => undefined) } }, {
      provided: { kb: { state, act: () => assert.fail('没有按键') }, i18n: { locale: 'zh-Hans' } },
    });
    return { state, shown: () => field.byClass('comp').map(c => [c.textContent, c.children.filter(e => e.tagName.toLowerCase() === 'b').map(e => e.textContent)]) };
  };
  const end = await mount(6);
  assert.deepEqual(end.shown(), [['mi han', ['mi']], ['', []]]);
  // 光标在已固定的部分中间：前后两段各有加粗的部分
  const middle = await mount(1);
  assert.deepEqual(middle.shown(), [['m', ['m']], ['i han', ['i']]]);
  middle.state.compositionFixed = 0;
  await nextTick();
  assert.deepEqual(middle.shown(), [['m', []], ['i han', []]]);
});

test('波形的竖条：音量换成高度，夹在 4–40 像素；加在右端并保持恰好若干根，不足时左边补平；倒计时的秒数向上取整、至少为 1', () => {
  assert.deepEqual([0, 0.5, 1, -1, 2].map(barHeight), [4, 22, 40, 4, 40]);
  assert.deepEqual(pushLevel([], null, 3), [0, 0, 0]);
  assert.deepEqual(pushLevel([0, 0, 0], 0.5, 3), [0, 0, 0.5]);
  assert.deepEqual(pushLevel([0.1, 0.2, 0.3], 0.4, 3), [0.2, 0.3, 0.4]);
  // 宽度变化：变窄时保留最新的几根，变宽时左边补平
  assert.deepEqual(pushLevel([0.1, 0.2, 0.3], null, 2), [0.2, 0.3]);
  assert.deepEqual(pushLevel([0.1, 0.2], null, 4), [0, 0, 0.1, 0.2]);
  assert.deepEqual(pushLevel([0.1], 0.2, 0), []);
  assert.deepEqual([3000, 2001, 2000, 1, 0].map(secondsLeft), [3, 3, 2, 1, 1]);
});

test('语音条：由语音输入按钮开始的一次替换输入框、文字显示在候选栏；没有声音时显示剩余秒数和缩短的细线，等待结果时显示「正在识别」；按住开始的不替换', async t => {
  const pack = { ...EMPTY_KEYBOARD.pack, id: 'zh', lang: 'zh-Hans' };
  const state = reactive<KeyboardState>({
    ...EMPTY_KEYBOARD, lang: 'zh', packs: [pack], pack, mode: { id: 'simplified', label: '简体', key: '简', lang: 'zh-Hans' },
    text: '已有的文字', caret: 5, selStart: 5, selEnd: 5, canDictate: true, candidates: words(0, 2),
  });
  const voice = reactive<{ -readonly [K in keyof KbService['voice']]: KbService['voice'][K] }>({ level: null, ending: null });
  const acts: unknown[] = [];
  const bar = new FakeElement('div');
  const field = new FakeElement('div');
  const provided: Parts<PageServices> = {
    kb: { state, voice, act: a => { acts.push(a); } },
    i18n: { locale: 'zh-Hans' },
    overlay: { open: () => () => undefined },
  };
  const slot = (el: FakeElement): Parts<PageServices> => ({ slot: { mount: render => render(el as unknown as HTMLElement) ?? (() => undefined) } });
  await loadPage(t, candidates, slot(bar), { provided });
  await loadPage(t, textField, slot(field), { provided });
  // 输入框里的按钮数、是否为语音条、提示文字、细线的宽度
  const shown = (): unknown[] => [
    field.byClass('icon-btn').length, field.byClass('voice').length, field.byClass('tip').map(el => el.textContent), field.byClass('count').map(el => el.style['width']),
  ];
  const speech = (): unknown[] => [bar.byClass('cand').length, bar.byClass('said').map(el => el.children.map(c => c.textContent)), bar.byClass('hint').map(el => el.textContent)];
  assert.deepEqual([shown(), speech()], [[4, 0, [], []], [2, [], []]]);
  assert.equal(speechOf(state), null);

  // 按住开始：输入框和候选栏不变
  Object.assign(state, { dictating: true, dictation: '半句', dictationRun: { hold: true, said: '', waiting: false } });
  await nextTick();
  assert.deepEqual([shown(), speech(), field.byClass('dict').map(el => el.textContent)], [[4, 0, [], []], [2, [], []], ['半句']]);

  // 语音输入按钮开始：语音条只留语音输入按钮(高亮)，候选栏显示已说完的和半句
  Object.assign(state, { dictationRun: { hold: false, said: '今天好累。', waiting: false }, dictation: '明天' });
  voice.level = 0.6;
  await nextTick();
  assert.deepEqual([shown(), speech()], [[1, 1, [], []], [0, [['今天好累。', '明天']], []]]);
  assert.deepEqual([field.byClass('wave').length, field.byClass('calm').length, field.byClass('icon-btn')[0]?.classes.includes('on')], [1, 0, true]);
  field.byClass('icon-btn')[0]?.fire('mousedown');
  assert.deepEqual(acts, [{ kind: 'dictate' }]);

  // 没有声音：灰色平线、剩余秒数、细线按剩余时间缩短
  voice.ending = { left: 900, span: 1500 };
  await nextTick();
  assert.deepEqual(shown(), [1, 1, ['1 秒后结束'], ['60%']]);
  assert.deepEqual([field.byClass('calm').length, field.byClass('flat').length], [1, 1]);
  voice.ending = null;
  await nextTick();
  assert.deepEqual([shown(), field.byClass('flat').length], [[1, 1, [], []], 0]);

  // 等待结果：三个圆点和「正在识别」，语音输入按钮不高亮；尚无文字时候选栏显示说明
  Object.assign(state, { dictating: false, dictation: '', dictationRun: { hold: false, said: '', waiting: true } });
  voice.level = null;
  await nextTick();
  assert.deepEqual([shown(), speech()], [[1, 1, ['正在识别'], []], [0, [], ['识别完成后文字进入输入框']]]);
  assert.deepEqual([field.byClass('dots').length, field.byClass('wave').length, field.byClass('icon-btn')[0]?.classes.includes('on')], [1, 0, false]);
  state.dictationRun = { hold: false, said: '停下之后的一句', waiting: true };
  await nextTick();
  assert.deepEqual(speech(), [0, [['停下之后的一句', '']], []]);

  // 结果到齐：恢复输入框和候选
  state.dictationRun = null;
  await nextTick();
  assert.deepEqual([shown(), speech(), field.byClass('ch').map(el => el.textContent).join('')], [[4, 0, [], []], [2, [], []], '已有的文字']);
});

test('联想词：没有候选时候选栏列联想词，均不高亮，点选发出按文字选的操作；有候选时列候选、第一个高亮、按标识选；联想词变化时更换目录', async t => {
  const pack = { ...EMPTY_KEYBOARD.pack, id: 'zh', lang: 'zh-Hans' };
  const state = reactive<KeyboardState>({
    ...EMPTY_KEYBOARD, lang: 'zh', packs: [pack], pack, mode: { id: 'simplified', label: '简体', key: '简', lang: 'zh-Hans' }, predictions: ['好', '们'],
  });
  const acts: unknown[] = [];
  const bar = new FakeElement('div');
  const provided: Parts<PageServices> = {
    kb: { state, act: a => { acts.push(a); } },
    i18n: { locale: 'zh-Hans' },
    overlay: { open: () => () => undefined },
  };
  await loadPage(t, candidates, { slot: { mount: render => render(bar as unknown as HTMLElement) ?? (() => undefined) } }, { provided });
  const shown = (): [string, boolean][] => bar.byClass('cand').map(el => [el.textContent, el.classes.includes('first')]);
  assert.equal(predicting(state), true);
  assert.deepEqual(shown(), [['好', false], ['们', false]]);
  bar.byClass('cand')[1]?.fire('mousedown');
  assert.deepEqual(acts, [{ kind: 'predict', text: '们' }]);
  state.predictions = ['吗'];
  await nextTick();
  assert.deepEqual(shown(), [['吗', false]]);
  // 开始新的输入：候选替换联想词
  state.predictions = [];
  state.candidates = [{ index: 4, text: '你' }, { index: 7, text: '尼' }];
  await nextTick();
  assert.equal(predicting(state), false);
  assert.deepEqual(shown(), [['你', true], ['尼', false]]);
  bar.byClass('cand')[1]?.fire('mousedown');
  assert.deepEqual(acts.at(-1), { kind: 'select', index: 7 });
  // 两者并存时列候选
  state.predictions = ['好'];
  await nextTick();
  assert.deepEqual(shown(), [['你', true], ['尼', false]]);
  state.candidates = [];
  state.predictions = [];
  await nextTick();
  assert.deepEqual(shown(), []);
});
