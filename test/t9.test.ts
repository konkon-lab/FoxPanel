import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { nextTick, reactive } from 'vue';
import type { ImePack, KeyboardState, PartSize } from '@konkon-lab/foxpanel-sdk';
import { HOLD_MS } from '../components/_shared/space-hold.ts';
import { T9_DIGITS, T9_GROUPS, T9_KEYS } from '../components/_shared/t9-keys.ts';
import { EMPTY_KEYBOARD } from '../components/ime/src/empty.ts';
import { layoutOf, parseIme, requiredOf, schemasOf } from '../components/ime/src/imepack.ts';
import layoutPage from '../components/layout-t9/src/page.ts';
import { FLOW, keyRows, padInput, t9Of, type KbView } from '../components/pad-input/src/flow.ts';
import { slotService } from '../src/panel/slot.ts';
import { providesOf, shapeOf, textOf } from '../src/shared/manifest.ts';
import type { Text } from '../src/shared/public/base.ts';
import { manifestOf } from './component-config.ts';
import { loadPage } from './component-context.ts';

// 九宫格(components/lang-t9、components/layout-t9)：语言清单的 contributes.keyboard 和它带的 rime 文件；布局的清单和页面代码
// (以模拟的元素和上下文运行：每个键发送的内容、数字页、语言键和模式键、退格连发、向根组件报告的宽度、卸载)；键位的对照表(components/_shared/t9-keys.ts)与九宫格键盘、手柄输入、方案文件一致。

const LANG = path.resolve(import.meta.dirname, '..', 'components', 'lang-t9');
const SCHEMA = 't9_pinyin';

const schemaText = (): string => fs.readFileSync(path.join(LANG, 'rime', `${SCHEMA}.schema.yaml`), 'utf8');

// ---- 页面代码所用的元素接口 ----

type Child = FakeElement | string;

class FakeElement {
  readonly tag: string;
  className = '';
  type = '';
  innerHTML = '';
  hidden = false;
  disabled = false;
  clientHeight = 0;
  scrollHeight = 0;
  scrollTop = 0;
  ariaLabel: string | null = null;
  ariaPressed: string | null = null;
  readonly style: Record<string, string> = {};
  private parent: FakeElement | null = null;
  private nodes: Child[] = [];
  private readonly listeners = new Map<string, (() => void)[]>();

  constructor(tag: string) {
    this.tag = tag;
  }

  get children(): FakeElement[] {
    return this.nodes.filter((n): n is FakeElement => typeof n !== 'string');
  }

  get textContent(): string {
    return this.nodes.map(n => (typeof n === 'string' ? n : n.textContent)).join('');
  }

  set textContent(text: string) {
    this.nodes = text ? [text] : [];
  }

  append(...nodes: Child[]): void {
    for (const n of nodes) {
      if (typeof n !== 'string') n.parent = this;
      this.nodes.push(n);
    }
  }

  replaceChildren(...nodes: Child[]): void {
    this.nodes = [];
    this.append(...nodes);
  }

  remove(): void {
    if (this.parent) this.parent.nodes = this.parent.nodes.filter(n => n !== this);
    this.parent = null;
  }

  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], fn]);
  }

  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }

  // 自己下面的全部元素(先自己的孩子，再往下)
  all(): FakeElement[] {
    return this.children.flatMap(c => [c, ...c.all()]);
  }
}

// 假的 document：建元素，记着挂在它上面的监听
class FakeDocument {
  readonly listeners = new Map<string, Set<() => void>>();

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }

  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(fn));
  }

  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
}

// 模拟的 ResizeObserver：记录观察的元素，测试调用 fire 模拟其大小变化
class FakeResizeObserver {
  static readonly all = new Set<FakeResizeObserver>();
  private readonly fn: () => void;
  private watching = 0;

  constructor(fn: () => void) {
    this.fn = fn;
    FakeResizeObserver.all.add(this);
  }

  observe(): void {
    this.watching++;
  }

  disconnect(): void {
    FakeResizeObserver.all.delete(this);
  }

  static fire(): void {
    for (const o of FakeResizeObserver.all) if (o.watching) o.fn();
  }
}

// ---- 假的上下文 ----

type Action = { kind: string } & Record<string, unknown>;

const pack = (id: string, short: string, keys: Record<string, Text>): ImePack => ({
  ...EMPTY_KEYBOARD.pack, id, name: id, short, modes: Object.entries(keys).map(([mode, key]) => ({ id: mode, label: mode, key, lang: 'und' })),
});
const PINYIN = pack('yanuo.lang-zh', '拼', { simplified: { 'zh-Hans': '简', en: 'S' }, traditional: { 'zh-Hans': '繁', en: 'T' } });
const T9 = pack('yanuo.lang-t9', '九', { simplified: '简', traditional: '繁' });
const ENGLISH = pack('yanuo.lang-en', 'EN', { word: 'W' });

interface Board {
  doc: FakeDocument;
  slot: FakeElement;
  acts: Action[];
  preferred: (PartSize | null)[];             // 向根组件报告的大小，按报告顺序
  langKeys: FakeElement[];                    // 交给按键渲染服务的语言键(ctx.keys.langKey)，按先后
  floats: FakeElement[];                      // 挂着按住说话浮窗的键(ctx.keys.voiceFloat)，卸载后移除
  state: KeyboardState;
  current: { lang: string; mode: string };
  key(className: string): FakeElement;        // 类名中包含该词的键
  main(): FakeElement[];                      // 中间九个键
  punct(): FakeElement[];                     // 左边一列的键：标点，或可选的读法
  press(e: FakeElement): Action[];            // 按一下，返回这一下发出的操作
  tap(e: FakeElement): Action[];              // 点一下左边一列里的键(按下、松开、click)，返回发出的操作
  unload(): Promise<void>;
}

// 加载九宫格键盘；测试结束时卸载
async function mountBoard(t: TestContext, packs: ImePack[], lang: string): Promise<Board> {
  const doc = new FakeDocument();
  Object.assign(globalThis, { document: doc, ResizeObserver: FakeResizeObserver });
  const slot = new FakeElement('div');
  const acts: Action[] = [];
  const preferred: Board['preferred'] = [];
  const langKeys: FakeElement[] = [];
  const floats: FakeElement[] = [];
  const state = reactive<KeyboardState>({ ...EMPTY_KEYBOARD, packs });
  const current = reactive({ lang, mode: '' });
  const inUse = (): ImePack => state.packs.find(p => p.id === current.lang) ?? state.packs[0] ?? assert.fail('没有语言');
  const { unload } = await loadPage(t, layoutPage, {
    slot: { ...slotService(slot as unknown as HTMLElement), prefer: size => { preferred.push(size); } },
  }, {
    provided: {
      kb: {
        state,
        get pack() { return inUse(); },
        get mode() { return inUse().modes.find(m => m.id === current.mode) ?? inUse().modes[0]!; },
        // 切换语言和模式的操作同步更新当前语言和模式，其他操作仅记录
        act: a => {
          acts.push(a);
          if (a.kind !== 'lang') return;
          if (a.lang !== current.lang) current.mode = '';
          current.lang = a.lang;
          if (a.mode !== undefined) current.mode = a.mode;
        },
      },
      keys: {
        langKey: key => { langKeys.push(key as unknown as FakeElement); },
        voiceFloat: key => {
          floats.push(key as unknown as FakeElement);
          return () => { floats.splice(floats.indexOf(key as unknown as FakeElement), 1); };
        },
      },
      i18n: { text: text => textOf(text, 'zh-Hans') },
    },
  });
  const buttons = (): FakeElement[] => slot.all().filter(e => e.tag === 'button');
  return {
    doc, slot, acts, preferred, langKeys, floats, state, current,
    key: className => buttons().find(b => b.className.split(' ').includes(className)) ?? assert.fail(`没有 ${className}`),
    main: () => buttons().filter(b => b.className.split(' ').includes('t9-letter')),
    punct: () => slot.all().find(e => e.className === 't9-list')?.children ?? assert.fail('没有左边一列'),
    press: e => {
      const before = acts.length;
      e.fire('mousedown');
      doc.fire('mouseup');
      return acts.slice(before);
    },
    tap: e => {
      const before = acts.length;
      e.fire('mousedown');
      doc.fire('mouseup');
      e.fire('click');
      return acts.slice(before);
    },
    unload,
  };
}

// 中间九个键上的字(不含右上角的数字)
const labels = (b: Board): string[] => b.main().map(k => k.children[0]?.textContent ?? '');

test('九宫格拼音的清单：只给 keyboard 服务数据，方案 t9_pinyin，回车交给方案，简体和繁体两种模式；方案文件和它用的 Lua 文件均存在', () => {
  const m = manifestOf(LANG);
  assert.deepEqual([m.id, shapeOf(m), m.page, m.main], ['yanuo.lang-t9', { form: 'data', of: 'keyboard' }, undefined, undefined]);
  const ime = parseIme(m.contributes['keyboard'], m.name);
  assert.deepEqual([ime.engine, ime.schema, ime.enter, ime.latin, ime.short, ime.lang], ['rime', SCHEMA, 'rime', false, '九', 'zh-Hans']);
  assert.deepEqual(ime.modes.map(mode => [mode.id, mode.key, mode.switches]), [
    ['simplified', '简', { zh_simp_s2t: false }],
    ['traditional', '繁', { zh_simp_s2t: true }],
  ]);
  assert.deepEqual(schemasOf(ime), [SCHEMA]);
  const text = schemaText();
  assert.match(text, new RegExp(`^  schema_id: ${SCHEMA}$`, 'm'));
  assert.match(text, /^  dictionary: clover$/m);
  // 方案引用的 Lua(过滤器、按键处理)和它们共用的键位表均存在
  const lua = [...text.matchAll(/^ {4}- lua_(?:filter|processor)@\*(\w+)$/gm)].map(m => m[1]);
  assert.deepEqual(lua, ['t9_unfix', 't9_pinyin']);
  for (const name of [...lua, 't9_table']) assert.ok(fs.existsSync(path.join(LANG, 'rime', 'lua', `${name}.lua`)), name);
});

const DICT = path.resolve(import.meta.dirname, '..', 'vendor', 'rime', 'data', 'clover.base.dict.yaml');

test('九宫格拼音的音节表：与四叶草拼音词库里单字的音节相同(不用字母写的 ê 除外)', { skip: fs.existsSync(DICT) ? false : '没有 vendor/rime' }, () => {
  const lua = fs.readFileSync(path.join(LANG, 'rime', 'lua', 't9_table.lua'), 'utf8');
  const listed = (/^local SYLLABLES = \[\[\n([^\]]+)\]\]$/m.exec(lua)?.[1] ?? assert.fail('Lua 里没有音节表')).split(/\s+/).filter(Boolean);
  const used = new Set<string>();
  for (const line of fs.readFileSync(DICT, 'utf8').split(/\r?\n/)) {
    const code = line.startsWith('#') ? undefined : line.split('\t')[1];
    for (const syllable of code?.split(' ') ?? []) if (/^[a-z]+$/.test(syllable)) used.add(syllable);
  }
  assert.deepEqual(listed, [...used].sort());
});

test('九宫格键盘的清单：挂入 layout 插槽的部件，仅有页面入口、无数据文件，提供布局名 t9-keys，依赖 keyboard 和 keys 服务；插件注入 kb、i18n 和 keys', () => {
  const m = manifestOf('components/layout-t9');
  assert.deepEqual([m.id, m.slot, m.page, m.data, m.renderer, m.main, m.provides, m.requires], ['yanuo.layout-t9', 'layout', 'page.js', undefined, undefined, undefined, { [T9_KEYS]: {} }, { keyboard: {}, keys: {} }]);
  // 九宫格拼音依赖的正是该组件提供的布局名，手柄输入据此找到这种语言
  const lang = manifestOf(LANG);
  assert.deepEqual(lang.requires, { [T9_KEYS]: {}, keyboard: {} });
  const layout = layoutOf(requiredOf(lang), [{ id: m.id, provides: providesOf(m) }]) ?? assert.fail('九宫格拼音没有布局');
  const pack = { ...parseIme(lang.contributes['keyboard'], lang.name), id: lang.id, name: lang.name, layout: layout.id, layoutName: layout.name };
  assert.equal(t9Of([pack], '')?.id, lang.id);
  assert.deepEqual([layoutPage.name, layoutPage.inject], ['yanuo.layout-t9', ['kb', 'i18n', 'keys']]);
});

test('九宫格的键：中间九个为分词键和八组字母键、右上角标注 1–9，各发送本组的第一个字母；0 直接插入；空格、回车、退格发送键位', async t => {
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  assert.equal(b.slot.all().filter(e => e.tag === 'button').length, 37);
  assert.deepEqual(labels(b), ['分词', 'ABC', 'DEF', 'GHI', 'JKL', 'MNO', 'PQRS', 'TUV', 'WXYZ']);
  assert.deepEqual(b.main().map(k => k.children[1]?.textContent), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  // 字母键放在第 1–3 行、第 2–4 列
  assert.deepEqual(b.main().map(k => k.style['gridArea']), ['1 / 2', '1 / 3', '1 / 4', '2 / 2', '2 / 3', '2 / 4', '3 / 2', '3 / 3', '3 / 4']);
  const [sep, ...letters] = b.main();
  assert.deepEqual(letters.flatMap(k => b.press(k)), ['KeyA', 'KeyD', 'KeyG', 'KeyJ', 'KeyM', 'KeyP', 'KeyT', 'KeyW'].map(code => ({ kind: 'key', code, shift: false })));
  // 分词键和重输键：没在输入时不发，输入中发 Quote、Delete
  assert.ok(sep);
  assert.deepEqual([...b.press(sep), ...b.press(b.key('t9-reset'))], []);
  b.state.composition = 'ni';
  assert.deepEqual([...b.press(sep), ...b.press(b.key('t9-reset'))], [{ kind: 'key', code: 'Quote', shift: false }, { kind: 'key', code: 'Delete', shift: false }]);
  assert.deepEqual(b.press(b.key('t9-zero')), [{ kind: 'text', text: '0' }]);
  assert.deepEqual(
    ['t9-space', 't9-enter', 't9-back'].flatMap(name => b.press(b.key(name))),
    ['Space', 'Enter', 'Backspace'].map(code => ({ kind: 'key', code, shift: false })),
  );
  // 图标键和文字随状态变化的键有读屏名字
  assert.deepEqual(['t9-back', 't9-space', 't9-enter', 't9-lang', 't9-mode'].map(name => b.key(name).ariaLabel), ['退格', '空格', '回车', '切换语言', '切换模式']);
});

test('九宫格左边一列的标点：共 20 个，最前是「，。？！」；点一下直接插入，仅按下不插入；细条标出滚动到的位置，内容不超过一屏时隐藏', async t => {
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  const marks = ['，', '。', '？', '！', '、', '：', '；', '……', '“', '”', '（', '）', '～', '——', '《', '》', '@', '#', '&', '*'];
  assert.deepEqual(b.punct().map(k => k.textContent), marks);
  assert.deepEqual(b.punct().flatMap(k => b.tap(k)), marks.map(text => ({ kind: 'text', text })));
  // 按下后拖动：页面宿主拦截随后的 click，键收不到，不插入
  assert.deepEqual(b.punct().flatMap(k => b.press(k)), []);

  const column = b.slot.all().find(e => e.className === 't9-list') ?? assert.fail('没有左边一列');
  const bar = b.slot.all().find(e => e.className === 't9-bar') ?? assert.fail('没有细条');
  column.fire('scroll');
  assert.equal(bar.hidden, true);
  Object.assign(column, { clientHeight: 100, scrollHeight: 500, scrollTop: 100 });
  column.fire('scroll');
  assert.deepEqual([bar.hidden, bar.style['top'], bar.style['height']], [false, '20%', '20%']);
  // 高度变化时重画
  Object.assign(column, { clientHeight: 250, scrollTop: 0 });
  FakeResizeObserver.fire();
  assert.deepEqual([bar.style['top'], bar.style['height']], ['0%', '50%']);
  Object.assign(column, { clientHeight: 500 });
  column.fire('scroll');
  assert.equal(bar.hidden, true);
});

test('九宫格左边一列的读法：输入法给出可选读法时列出这些读法，输入串正在使用的加亮，点一下发 spell；读法变化时回到最前，读法没有时换回标点，其余的状态变化保持滚动到的位置', async t => {
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  const column = b.slot.all().find(e => e.className === 't9-list') ?? assert.fail('没有左边一列');
  // 各键上的字和加亮的那一个
  const shown = (): [string[], string[]] => [b.punct().map(k => k.textContent), b.punct().filter(k => k.className.split(' ').includes('on')).map(k => k.textContent)];
  // 标点滚动后插入一个：文字变化，滚动到的位置保持不变
  column.scrollTop = 80;
  b.state.text = '、';
  await nextTick();
  assert.deepEqual([column.scrollTop, b.punct().length], [80, 20]);

  Object.assign(b.state, { composition: 'ni hao', spellings: ['ni', 'mi'], spelling: 0 });
  await nextTick();
  assert.deepEqual([shown(), column.scrollTop], [[['ni', 'mi'], ['ni']], 0]);
  assert.deepEqual(b.punct().flatMap(k => b.tap(k)), [{ kind: 'spell', index: 0 }, { kind: 'spell', index: 1 }]);
  // 选用一个读法时回到最前：下一个音节的读法与这一批完全相同时这一列不重建
  column.scrollTop = 30;
  b.tap(b.punct()[1] ?? assert.fail('没有读法'));
  assert.equal(column.scrollTop, 0);
  // 同一批读法、正在使用的换了一个：只换加亮，滚动到的位置保持不变
  column.scrollTop = 30;
  b.state.spelling = 1;
  await nextTick();
  assert.deepEqual([shown(), column.scrollTop], [[['ni', 'mi'], ['mi']], 30]);
  Object.assign(b.state, { composition: 'mi han', spellings: ['han', 'gan', 'gao', 'hao'], spelling: null });
  await nextTick();
  assert.deepEqual([shown(), column.scrollTop], [[['han', 'gan', 'gao', 'hao'], []], 0]);

  column.scrollTop = 30;
  Object.assign(b.state, { composition: '', spellings: [], spelling: null });
  await nextTick();
  assert.deepEqual([b.punct().length, b.punct()[0]?.textContent, column.scrollTop], [20, '，', 0]);
  assert.deepEqual(b.tap(b.punct()[0] ?? assert.fail('没有标点')), [{ kind: 'text', text: '，' }]);
});

test('九宫格的数字页：按 123 后中间九个键印 1–9、直接插入数字，开关键印「返回」；再按一下回到字母', async t => {
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  const page = b.key('t9-page');
  assert.deepEqual([page.textContent, page.ariaPressed], ['123', 'false']);
  assert.deepEqual(b.press(page), []);
  assert.deepEqual([page.textContent, page.ariaPressed, page.className.split(' ').includes('on')], ['返回', 'true', true]);
  assert.deepEqual(labels(b), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  assert.ok(b.main().every(k => k.children[1]?.hidden === true));
  assert.deepEqual(b.main().flatMap(k => b.press(k)), ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(text => ({ kind: 'text', text })));
  b.press(page);
  assert.deepEqual([page.textContent, labels(b)[1], b.main()[1]?.children[1]?.hidden], ['123', 'ABC', false]);
  assert.deepEqual(b.press(b.main()[1] ?? assert.fail('没有 ABC 键')), [{ kind: 'key', code: 'KeyA', shift: false }]);
});

test('九宫格的语言键和模式键：语言键按下交给按键渲染服务(换语言或开语言面板)，两种语言时印「甲/乙」、当前的加深，多于两种只印当前的加小三角；模式键按一下换下一种；只有一种语言或一种模式时不能按', async t => {
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  const lang = b.key('t9-lang');
  const mode = b.key('t9-mode');
  // 键上的文字及加深显示的部分
  const shown = (k: FakeElement): [string, string[]] => [k.textContent, k.all().filter(e => e.className === 'cur').map(e => e.textContent)];
  assert.deepEqual([shown(lang), lang.disabled, shown(mode), mode.disabled], [['拼/九', ['九']], false, ['简/繁', ['简']], false]);
  assert.deepEqual(b.press(mode), [{ kind: 'lang', lang: T9.id, mode: 'traditional' }]);
  await nextTick();
  assert.deepEqual(shown(mode), ['简/繁', ['繁']]);
  // 语言键本身不发送操作：交由服务处理，并附带其自身元素(语言面板从其上方弹出)
  assert.deepEqual([b.press(lang), b.langKeys], [[], [lang]]);
  b.current.lang = PINYIN.id;
  b.current.mode = '';
  await nextTick();
  // 拼音的 key 有几种语言：取界面语言的
  assert.deepEqual([shown(lang), shown(mode)], [['拼/九', ['拼']], ['简/繁', ['简']]]);
  b.state.packs = [PINYIN, T9, ENGLISH];
  b.current.lang = ENGLISH.id;
  await nextTick();
  assert.deepEqual([shown(lang), lang.disabled, shown(mode), mode.disabled], [['EN▴', ['EN']], false, ['W', ['W']], true]);
  assert.deepEqual([b.press(mode), b.press(lang), b.langKeys.length], [[], [], 2]);
  b.state.packs = [T9];
  b.current.lang = T9.id;
  await nextTick();
  assert.deepEqual([shown(lang), lang.disabled], [['九', ['九']], true]);
});

test('九宫格的退格按住连发，松开停止；卸载后清空键区、移除 document 上的监听并停止连发', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  const back = b.key('t9-back');
  back.fire('mousedown');
  assert.equal(b.acts.length, 1);
  t.mock.timers.tick(419);
  assert.equal(b.acts.length, 1);
  t.mock.timers.tick(1);
  t.mock.timers.tick(55 * 3);
  // 第一次按下不带 repeat，连发的均带
  const first = { kind: 'key', code: 'Backspace', shift: false };
  const repeated = { ...first, repeat: true };
  assert.deepEqual(b.acts, [first, repeated, repeated, repeated]);
  b.doc.fire('mouseup');
  t.mock.timers.tick(1000);
  assert.equal(b.acts.length, 4);

  back.fire('mousedown');
  t.mock.timers.tick(420);
  t.mock.timers.tick(55);
  assert.deepEqual(b.acts.slice(4), [first, repeated]);
  await b.unload();
  assert.deepEqual([b.slot.children.length, b.doc.listeners.get('mouseup')?.size], [0, 0]);
  t.mock.timers.tick(1000);
  assert.equal(b.acts.length, 6);
});

test('九宫格的空格：按住说话可用时按住满 0.4 秒开始语音输入并保持按下的样子，松开结束，不满即松开是一个空格；浮窗挂在空格键上，卸载时移除', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  const space = b.key('t9-space');
  const typed = { kind: 'key', code: 'Space', shift: false };
  assert.deepEqual(b.floats, [space]);
  // 不可用(语音输入不可用)：按下即输入空格
  assert.deepEqual(b.press(space), [typed]);

  Object.assign(b.state, { canDictate: true, settings: { ...b.state.settings, holdToDictate: true } });
  // 不满时限：松开时才输入空格
  space.fire('mousedown');
  t.mock.timers.tick(HOLD_MS - 1);
  assert.equal(b.acts.length, 1);
  b.doc.fire('mouseup');
  assert.deepEqual(b.acts.slice(1), [typed]);

  space.fire('mousedown');
  t.mock.timers.tick(HOLD_MS);
  assert.deepEqual([b.acts.slice(2), space.className.split(' ').includes('held')], [[{ kind: 'dictateHold', on: true }], true]);
  b.doc.fire('mouseup');
  assert.deepEqual([b.acts.slice(3), space.className.split(' ').includes('held')], [[{ kind: 'dictateHold', on: false }], false]);

  // 有输入串时空格用于选词：按下即发
  b.state.composition = 'ni';
  assert.deepEqual(b.press(space), [typed]);
  await b.unload();
  assert.deepEqual(b.floats, []);
});

test('九宫格向根组件报告的宽度：插槽高度 × 1.67(向上取整)，高度变化时重新报告，尚未取得高度时不报告；卸载时撤回', async t => {
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  const root = b.slot.children[0] ?? assert.fail('没有键区');
  FakeResizeObserver.fire();
  assert.deepEqual(b.preferred, []);
  root.clientHeight = 330;
  FakeResizeObserver.fire();
  root.clientHeight = 400;
  FakeResizeObserver.fire();
  assert.deepEqual(b.preferred, [{ width: 552 }, { width: 668 }]);
  await b.unload();
  assert.deepEqual([b.preferred.at(-1), FakeResizeObserver.all.size], [null, 0]);
});

test('布局名 t9-keys 的键位：2–9 各一组，八组不重不漏地覆盖 a–z，各发本组的第一个字母；九宫格键盘和手柄输入的八个字母键都与对照表一致', async t => {
  assert.deepEqual(T9_DIGITS, ['2', '3', '4', '5', '6', '7', '8', '9']);
  assert.equal(T9_DIGITS.map(d => T9_GROUPS[d].letters).join(''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  for (const d of T9_DIGITS) assert.equal(T9_GROUPS[d].code, `Key${T9_GROUPS[d].letters[0]}`);
  // 数字、键上的字、发出的键位
  const table = T9_DIGITS.map(d => [d, T9_GROUPS[d].letters, T9_GROUPS[d].code]);
  const b = await mountBoard(t, [PINYIN, T9], T9.id);
  assert.deepEqual(b.main().slice(1).map(k => [k.children[1]?.textContent, k.children[0]?.textContent, b.press(k)[0]?.['code']]), table);
  const kb: KbView = { status: 'ready', composition: '', candidates: [], more: false, text: '' };
  const pad = (['left', 'right'] as const).flatMap(hand => keyRows(hand, null).map(({ key, text, digit }) => {
    const down = { kind: 'key', hand, key, down: true } as const;
    assert.deepEqual(padInput({ ...FLOW, digits: true }, kb, down).acts, [{ kind: 'text', text: digit }]);
    const [act] = padInput(FLOW, kb, down).acts;
    return [digit, text, act?.kind === 'key' ? act.code : ''];
  }));
  assert.deepEqual(pad.sort(), table);
});

test('布局名 t9-keys 的键位与方案一致：方案的字母表为八组各自发送的字母和表示已固定读法的 26 个大写字母，拼写规则将每个字母替换为该组所发送的字母，Lua 里的键位相同；方案将输入中的回车、Delete 分别作为上屏首选和清除输入串', () => {
  const text = schemaText();
  // [发的字母, 该组字母(小写)]
  const letters = T9_DIGITS.map((d): [string, string] => [T9_GROUPS[d].code.replace(/^Key/, '').toLowerCase(), T9_GROUPS[d].letters.toLowerCase()]);
  const [, keys = '', fixed = ''] = /^ {2}alphabet: ([a-z]+)([A-Z]+)$/m.exec(text) ?? assert.fail('方案里没有字母表');
  assert.deepEqual([...keys].sort(), letters.map(([sent]) => sent).sort());
  assert.equal(fixed, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  // 已固定读法的音节：整个音节的大写，排在只打声母的规则之前(大写的不再缩成声母)
  const rules = [...text.matchAll(/^ {4}- (\w+)\//gm)].map(m => m[1]);
  assert.deepEqual(rules, ['derive', 'derive', 'abbrev', 'abbrev', 'xlit']);
  // 词库里写作 lue、nue 的音节另有 lve、nve 的拼写，排在最前，大写的拼写由此得到 LVE、NVE
  assert.match(text, /^ {4}- derive\/\^\(\[nl\]\)ue\$\/\$1ve\/ .*\n {4}- derive\/\^\(\[a-z\]\+\)\$\/\\U\$1\/ /m);
  assert.match(text, /^ {4}- derive\/\^\(\[a-z\]\+\)\$\/\\U\$1\/ /m);
  const lua = fs.readFileSync(path.join(LANG, 'rime', 'lua', 't9_table.lua'), 'utf8');
  const groups = [...(/^local GROUPS = \{(.+)\}$/m.exec(lua)?.[1] ?? assert.fail('Lua 里没有键位')).matchAll(/(\w) = "(\w+)"/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(groups.sort(), [...letters].sort());
  const xlit = /^ {4}- xlit\/([a-z]+)\/([a-z]+)\/$/m.exec(text) ?? assert.fail('方案里没有换字母的规则');
  const [, from = '', to = ''] = xlit;
  assert.equal(from, 'abcdefghijklmnopqrstuvwxyz');
  assert.equal(to.length, from.length);
  for (const [sent, group] of letters) {
    for (const c of group) assert.equal(to[from.indexOf(c)], sent, c);
  }
  assert.match(text, /^ {2}delimiter: " '"$/m);
  assert.match(text, /^editor:\n {2}bindings:\n {4}Return: confirm\n {4}Delete: cancel$/m);
});
