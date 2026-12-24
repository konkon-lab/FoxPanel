import { fakeDocument, fakeWindow, FakeElement } from './vue-dom.ts';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { nextTick, reactive } from 'vue';
import type { ImePack, KeyboardAction, KeyboardState, PageContext, Text } from '@konkon-lab/foxpanel-sdk';
import { langKeyAction } from '../components/keys/src/lang-key.ts';
import { EMPTY_KEYBOARD } from '../components/ime/src/empty.ts';
import { textOf } from '../src/shared/manifest.ts';
import type { Locale } from '../src/shared/public/base.ts';

// 按键渲染组件(components/keys)：语言键按下做什么；keys 服务画出的键区里的语言键、模式键、按住连发，和语言面板。

const { default: plugin } = await import('../components/keys/src/page.ts');

const packs = (...ids: string[]): { id: string }[] => ids.map(id => ({ id }));

test('语言键：启用两种语言时切换为另一种；多于两种时打开语言面板，面板已打开时再按则关闭；仅一种或没有时不执行操作', () => {
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en'), 'a.zh', false), { kind: 'switch', lang: 'a.en' });
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en'), 'a.en', false), { kind: 'switch', lang: 'a.zh' });
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en', 'a.t9'), 'a.t9', false), { kind: 'panel', open: true });
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en', 'a.t9'), 'a.t9', true), { kind: 'panel', open: false });
  assert.deepEqual([langKeyAction(packs('a.zh'), 'a.zh', false), langKeyAction([], '', false)], [null, null]);
  // 当前语言不在开着的里面(刚被关掉)：两种时换到第一种
  assert.deepEqual(langKeyAction(packs('a.zh', 'a.en'), 'a.gone', false), { kind: 'switch', lang: 'a.zh' });
});

const pack = (id: string, modes = EMPTY_KEYBOARD.pack.modes): ImePack => ({ ...EMPTY_KEYBOARD.pack, id, name: id, short: id, modes });
const ZH = pack('zh', [
  { id: 'simplified', label: { 'zh-Hans': '简体', en: 'Simplified' }, key: { 'zh-Hans': '简', en: 'S' }, lang: 'zh-Hans' },
  { id: 'traditional', label: { 'zh-Hans': '繁体', en: 'Traditional' }, key: { 'zh-Hans': '繁', en: 'T' }, lang: 'zh-Hant' },
]);
const LAYOUT = { rows: [[
  { id: 'lang', fn: 'lang', repeat: true }, { id: 'mode', fn: 'mode' }, { id: 'back', code: 'Backspace', repeat: true }, { id: 'tab', code: 'Tab', label: 'Tab' },
]] };

interface Layer {
  el: FakeElement;
  close(): void;   // 宿主关闭弹层(点击空白处)
}

// 加载按键渲染组件：模拟的键盘状态和弹层；测试结束时卸载
function load(t: TestContext, ...enabled: ImePack[]) {
  const state = reactive<KeyboardState>({ ...EMPTY_KEYBOARD, packs: enabled, pack: enabled[0]!, lang: enabled[0]!.id, mode: enabled[0]!.modes[0]! });
  const look = reactive<{ locale: Locale }>({ locale: 'zh-Hans' });
  const acts: KeyboardAction[] = [];
  const layers: Layer[] = [];
  const disposers: (() => void)[] = [];
  let service: { mount(part: PageContext, raw: unknown): () => void } | undefined;
  plugin.apply({
    kb: { state, get pack() { return state.pack; }, get mode() { return state.mode; }, act: (a: KeyboardAction) => { acts.push(a); } },
    i18n: { get locale() { return look.locale; }, text: (text: Text) => textOf(text, look.locale) },
    overlay: {
      open: (render: (el: FakeElement) => () => void) => {
        const el = new FakeElement('div');
        const cleanup = render(el);
        const layer = { el, close: () => {
          if (!layers.includes(layer)) return;
          layers.splice(layers.indexOf(layer), 1);
          cleanup();
        } };
        layers.push(layer);
        return layer.close;
      },
    },
    effect: (run: () => () => void) => { disposers.push(run()); },
    provide: (_name: string, value: typeof service) => { service = value; },
  } as unknown as PageContext);
  // 画一个键区；部件的上下文只有插槽和日志
  const mount = (): { board: FakeElement; unmount: () => void } => {
    const board = new FakeElement('div');
    const part = { slot: { mount: (render: (el: FakeElement) => () => void) => render(board) }, log: (text: string) => assert.fail(text) };
    const { mount: draw } = service ?? assert.fail('没有提供 keys 服务');
    let erase: (() => void) | null = draw(part as unknown as PageContext, LAYOUT);
    const unmount = (): void => {
      erase?.();
      erase = null;
    };
    disposers.push(unmount);
    return { board, unmount };
  };
  t.after(() => { for (const dispose of disposers.splice(0).reverse()) dispose(); });
  return { state, look, acts, layers, mount };
}

const key = (board: FakeElement, fn: string): FakeElement => board.byClass('key').find(e => e.attrs.get('data-fn') === fn) ?? assert.fail(`没有 ${fn} 键`);

async function press(e: FakeElement): Promise<void> {
  e.fire('mousedown');
  await nextTick();
}

test('语言面板：从按下的语言键上方弹出，整页一个；打开期间各键区的语言键高亮，在任一键区再按则关闭；由宿主关闭后可再次打开', async t => {
  const r = load(t, ZH, pack('en'), pack('ja'));
  const [first, second] = [r.mount(), r.mount()].map(({ board }) => key(board, 'lang')) as [FakeElement, FakeElement];
  const open = (): (string | boolean | undefined)[] => [first, second].flatMap(k => [k.classes.includes('lang-open'), k.attrs.get('aria-expanded')]);
  assert.deepEqual(open(), [false, 'false', false, 'false']);
  first.rect = { left: 30, top: 400 };
  second.rect = { left: 70, top: 300 };

  await press(first);
  assert.equal(r.layers.length, 1);
  const { style } = r.layers[0]!.el.byClass('picker')[0]!;
  assert.deepEqual([style['left'], style['bottom']], ['30px', `${fakeWindow.innerHeight - 400 + 8}px`]);
  assert.deepEqual(open(), [true, 'true', true, 'true']);
  await press(second);
  assert.deepEqual([r.layers.length, ...open()], [0, false, 'false', false, 'false']);

  await press(second);
  assert.equal(r.layers[0]?.el.byClass('picker')[0]?.style['left'], '70px');
  r.layers[0]?.close();
  await nextTick();
  assert.deepEqual(open(), [false, 'false', false, 'false']);
  await press(first);
  assert.equal(r.layers.length, 1);
  assert.deepEqual(r.acts, []);
});

test('语言面板：选择一种语言后切换并关闭；启用的语言减至两种时关闭，此时语言键直接切换', async t => {
  const r = load(t, ZH, pack('en'), pack('ja'));
  const lang = key(r.mount().board, 'lang');
  await press(lang);
  await press(r.layers[0]!.el.byClass('row').find(e => e.textContent === 'ja') ?? assert.fail('面板里没有 ja'));
  assert.deepEqual([r.acts.splice(0), r.layers.length], [[{ kind: 'lang', lang: 'ja' }], 0]);

  await press(lang);
  assert.equal(r.layers.length, 1);
  r.state.packs = [ZH, pack('en')];
  await nextTick();
  assert.deepEqual([r.layers.length, lang.classes.includes('lang-open'), lang.attrs.has('aria-expanded')], [0, false, false]);
  await press(lang);
  assert.deepEqual([r.acts, r.layers.length], [[{ kind: 'lang', lang: 'en' }], 0]);
});

test('按住连发：第一次按下不带 repeat，连发的均带；松开、移出键区、键区卸载时停止；没有标明连发的键按住仅执行一次', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = load(t, ZH);
  const { board, unmount } = r.mount();
  const [back, tab] = ['退格', 'Tab'].map(name => board.byClass('key').find(e => e.attrs.get('aria-label') === name || e.textContent === name)) as [FakeElement, FakeElement];
  const first = { kind: 'key', code: 'Backspace', shift: false };
  const repeated = { ...first, repeat: true };
  // 按住 ms 毫秒后执行 stop，返回按下后发出的操作
  const hold = (key: FakeElement, ms: number, stop: () => void): KeyboardAction[] => {
    key.fire('mousedown');
    t.mock.timers.tick(Math.min(ms, 420));
    t.mock.timers.tick(Math.max(0, ms - 420));
    stop();
    t.mock.timers.tick(1000);
    return r.acts.splice(0);
  };
  assert.deepEqual(hold(back, 420 + 54, () => fakeDocument.fire('mouseup')), [first]);
  assert.deepEqual(hold(back, 420 + 55 * 3, () => fakeDocument.fire('mouseup')), [first, repeated, repeated, repeated]);
  assert.deepEqual(hold(back, 420 + 55, () => board.byClass('keys')[0]?.fire('mouseleave')), [first, repeated]);
  assert.deepEqual(hold(tab, 2000, () => fakeDocument.fire('mouseup')), [{ kind: 'key', code: 'Tab', shift: false }]);
  assert.deepEqual(hold(back, 420 + 55, unmount), [first, repeated]);
  assert.equal(fakeDocument.count('mouseup'), 0);
});

test('模式键：显示各模式的字，随界面语言变化；按一下切换到下一个模式，只有一种模式时禁用', async t => {
  const r = load(t, ZH, pack('en'));
  const mode = key(r.mount().board, 'mode');
  assert.equal(mode.textContent, '简/繁');
  r.look.locale = 'en';
  await nextTick();
  assert.equal(mode.textContent, 'S/T');
  await press(mode);
  assert.deepEqual(r.acts, [{ kind: 'lang', lang: 'zh', mode: 'traditional' }]);
  r.state.pack = pack('en');
  await nextTick();
  assert.equal(mode.disabled, true);
});
