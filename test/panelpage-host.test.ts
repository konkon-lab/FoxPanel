// 面板页面宿主(src/panel/main.ts)和画布页面宿主(src/panel/canvas.ts)：在模拟的 DOM 里运行真实的入口，每个测试打开一页，
// 宿主给页面的接口 window.fox 由测试给出。计划里的组件是从内存加载的模块。
import { fakeDocument, FakeElement, fakeWindow } from './vue-dom.ts';
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { Context, type Plugin } from 'cordis';
import { nextTick, watchSyncEffect } from 'vue';
import type { CanvasContext, PageContext, PanelPageService, Text } from '@konkon-lab/foxpanel-sdk';
import { WAIT_LOG_MS } from '../src/shared/component-services.ts';
import type { CodeComponent } from '../src/shared/public/fox.ts';
import type { CanvasPlan, PageApi, PageComponent, PageLook, PanelPagePlan } from '../src/shared/types.ts';
import { read } from './style-cascade.ts';
import { until } from './wait.ts';

const LIGHT: PageLook = { dark: false, locale: 'zh-Hans' };

// 当前一页取得的内容；页面登记的回调；页面发出的调用
let given: { plan: PanelPagePlan | CanvasPlan; look: PageLook; states: Record<string, unknown> };
const push = { look: (_: PageLook): void => undefined, visible: (_: boolean): void => undefined, signal: (_: unknown): void => undefined, state: (_id: string, _value: unknown): void => undefined };
const calls: unknown[][] = [];
const unused = (): never => assert.fail('没有用到的接口');
const fox: PageApi = {
  plan: () => Promise.resolve(given.plan),
  look: () => Promise.resolve(given.look),
  stateList: () => Promise.resolve(given.states),
  onLook: fn => { push.look = fn; },
  onVisible: fn => { push.visible = fn; },
  onSignal: fn => { push.signal = fn; },
  onState: fn => { push.state = fn; },
  onBus: () => undefined,
  onRelay: () => undefined,
  setDark: on => { calls.push(['setDark', on]); },
  hide: () => { calls.push(['hide']); },
  resize: (width, height) => {
    calls.push(['resize', width, height]);
    return Promise.resolve({ width: width ?? 600, height: height ?? 400 });
  },
  logWrite: (source, text, level) => { calls.push(['log', source, text, level]); },
  storageCall: unused, busSend: unused, busListen: unused, relayUse: unused, relayCall: unused,
};
Object.assign(fakeWindow, { fox });

// 等待插槽、等待服务的计时由 mock.timers.tick 推进
mock.timers.enable({ apis: ['setTimeout'] });

// 组件的模块：默认导出是 plugins 里的一项
const PLUGINS = Symbol.for('foxpanel.test.host');
const plugins: Plugin[] = [];
Object.assign(globalThis, { [PLUGINS]: plugins });
function code(id: string, apply: (ctx: PageContext) => void, inject: string[] = [], name: Text = id): CodeComponent {
  const n = plugins.push({ name: id, inject, apply }) - 1;
  return { id, name, config: { n }, url: `data:text/javascript,export default globalThis[Symbol.for('foxpanel.test.host')][${n}]` };
}

const panelPlan = (root: CodeComponent, more: Partial<PanelPagePlan> = {}): PanelPagePlan => ({
  kind: 'panel', id: 'a.panel', root, parts: {}, services: [], remotes: [], skin: null, sound: false, focusable: true, pieced: false,
  size: { width: 600, height: 400 }, preview: false, visible: true, ...more,
});

// 打开一页：按 src/panel/<page>.html 建立页面里的元素，重新运行它的入口。返回根元素和弹层容器(画布页面没有)
let pages = 0;
async function open(page: 'panel' | 'canvas', plan: PanelPagePlan | CanvasPlan, look = LIGHT, states: Record<string, unknown> = {}): Promise<{ root: FakeElement; overlay: FakeElement | null }> {
  given = { plan, look, states };
  calls.length = 0;
  const html = read(`src/panel/${page}.html`);
  fakeDocument.unlisten();
  fakeDocument.head.replaceChildren();
  fakeDocument.body.replaceChildren(...[...html.matchAll(/<div id="(\w+)" class="([^"]+)"><\/div>/g)].map(([, id = '', classes = '']) => {
    const el = new FakeElement('div');
    el.id = id;
    el.className = classes;
    return el;
  }));
  const entry = /<script type="module" src="\.\/([^"]+)">/.exec(html)?.[1] ?? assert.fail(`${page}.html 没有入口`);
  await import(`../src/panel/${entry}?page=${++pages}`);
  return { root: fakeDocument.getElementById('root') ?? assert.fail(`${page}.html 没有根元素`), overlay: fakeDocument.getElementById('overlay') };
}

// 根上下文上由宿主提供的服务的名字
const hostServices = (ctx: Context): string[] => Object.keys(ctx.reflect.props).filter(name => !(name in new Context().reflect.props)).sort();
const fake = (el: HTMLElement): FakeElement => el as unknown as FakeElement;
// 一个插槽元素
function slotEl(name: string): FakeElement {
  const el = new FakeElement('div');
  el.dataset['slot'] = name;
  return el;
}
// 根组件：带 slots 这几个插槽元素，加载后把上下文交给 got
const rootWith = (slots: readonly string[], got: (ctx: PageContext) => void = () => undefined, inject: string[] = []): CodeComponent => code('a.root', ctx => {
  ctx.effect(() => ctx.slot.mount(el => { fake(el).append(...slots.map(slotEl)); }));
  got(ctx);
}, inject, { 'zh-Hans': '演示', en: 'Demo' });

test('面板页面：全局服务是 i18n 和 overlay；加载计划里的服务、根组件和部件；部件的元素带插槽的类名和组件 id，对应的插槽元素出现后才放入并加载，一直没有的 5 秒后记一行警告', async () => {
  const loaded: string[] = [];
  const part = (id: string): PageComponent => code(id, () => { loaded.push(id); });
  let ctx: PageContext | undefined;
  const { root } = await open('panel', panelPlan(rootWith(['bar'], c => { ctx = c; }), {
    parts: { bar: [part('a.bar')], grid: [part('a.one'), part('a.two')], lost: [part('a.lost')] }, services: [code('a.service', () => { loaded.push('a.service'); })],
  }));
  await until(() => loaded.includes('a.service') && loaded.includes('a.bar'));
  assert.equal(loaded.length, 2);
  assert.deepEqual(hostServices(ctx ?? assert.fail('根组件没有加载')), ['i18n', 'overlay']);
  const parts = (slot: string): unknown[] => (ctx?.panel.parts(slot) ?? []).map(p => [p.id, p.slot, fake(p.el).classes, fake(p.el).dataset['component'], fake(p.el).parentElement === root.querySelector(`[data-slot="${slot}"]`)]);
  assert.deepEqual([parts('bar'), parts('none')], [[['a.bar', 'bar', ['fox-part', 'fox-bar'], 'a.bar', true]], []]);

  root.append(slotEl('grid'));
  await until(() => loaded.length === 4);
  assert.deepEqual(parts('grid'), [['a.one', 'grid', ['fox-part', 'fox-grid'], 'a.one', true], ['a.two', 'grid', ['fox-part', 'fox-grid'], 'a.two', true]]);
  assert.deepEqual(calls, []);
  mock.timers.tick(WAIT_LOG_MS);
  assert.deepEqual(calls, [['log', 'a.lost', 'not loaded: the panel has no element for slot lost', 'warn']]);
  assert.equal(loaded.length, 4);
});

test('面板页面：没有页面代码的部件由计划中 renderer 所写的服务绘制；该服务不能绘制、根组件或部件加载出错时，在它的元素里放带名字的标记，名字随界面语言变化', async t => {
  t.mock.method(console, 'error', () => undefined);
  const drawn: unknown[] = [];
  const service = code('a.draw', ctx => {
    ctx.provide('draw', { ink: 'black', mount(this: { ink: string }, part: PageContext, data: unknown) { drawn.push([this.ink, part.id, data]); return () => undefined; } });
    ctx.provide('flat', {});
  });
  let ctx: PageContext | undefined;
  const sheet = (id: string, renderer: string, data: unknown): PageComponent => ({ id, name: { 'zh-Hans': `数据 ${id}`, en: `Data ${id}` }, config: {}, data, renderer });
  const { root } = await open('panel', panelPlan(rootWith(['sheet'], c => { ctx = c; }, ['draw', 'flat']), {
    parts: { sheet: [sheet('a.sheet', 'draw', { rows: [1, 2] }), sheet('a.flat', 'flat', {}), code('a.bad', () => { throw new Error('bad part'); })] }, services: [service, code('a.off', () => { throw new Error('bad service'); })],
  }));
  await until(() => calls.length === 3);
  assert.deepEqual(drawn, [['black', 'a.sheet', { rows: [1, 2] }]]);
  assert.deepEqual(calls.sort(), [
    ['log', 'a.bad', 'page load failed: bad part', 'error'],
    ['log', 'a.flat', 'page load failed: service "flat" cannot render data', 'error'],
    ['log', 'a.off', 'page load failed: bad service', 'error'],
  ]);
  const marks = (): unknown[] => (ctx?.panel.parts('sheet') ?? []).map(p => fake(p.el).children.map(e => [e.className, e.textContent]));
  const mark = (text: string): unknown[] => [['fox-notice fox-failed', `⚠ ${text}`]];
  await nextTick();
  assert.deepEqual(marks(), [[], mark('数据 a.flat'), mark('a.bad')]);
  push.look({ dark: false, locale: 'en' });
  await nextTick();
  assert.deepEqual(marks(), [[], mark('Data a.flat'), mark('a.bad')]);
  assert.equal(root.byClass('fox-failed').length, 2);

  const broken = await open('panel', panelPlan(code('a.root', () => { throw new Error('bad root'); })));
  await until(() => broken.root.children.length > 0);
  assert.deepEqual([broken.root.children.map(e => e.textContent), calls], [['⚠ a.root'], [['log', 'a.root', 'page load failed: bad root', 'error']]]);
});

test('面板页面的外观：根元素和弹层容器的语言、深色取自宿主并随之变化，部件的元素不设语言；标题是面板的名字；皮肤加在页面的样式之后', async () => {
  let ctx: PageContext | undefined;
  const { root, overlay } = await open('panel', panelPlan(rootWith(['bar'], c => { ctx = c; }), {
    parts: { bar: [code('a.bar', () => undefined, [], { 'zh-Hans': '栏', en: 'Bar' })] }, skin: 'fox://component/a.skin/skin.css', preview: true,
  }), { dark: true, locale: 'en' });
  await until(() => ctx !== undefined);
  const shown = (): unknown[] => [
    [fakeDocument.documentElement, root, overlay].map(e => e?.lang), [root, overlay].map(e => e?.classes),
    fakeDocument.title, ctx?.panel.dark, ctx?.panel.parts('bar').map(p => p.name),
  ];
  assert.deepEqual(shown(), [['en', 'en', 'en'], [['fox-panel', 'fox-theme', 'dark'], ['fox-theme', 'dark']], 'Demo', true, ['Bar']]);
  push.look(LIGHT);
  await nextTick();
  assert.deepEqual(shown(), [['zh-Hans', 'zh-Hans', 'zh-Hans'], [['fox-panel', 'fox-theme'], ['fox-theme']], '演示', false, ['栏']]);
  assert.deepEqual(ctx?.panel.parts('bar').map(p => fake(p.el).lang), ['']);
  assert.deepEqual(fakeDocument.head.children.map(e => [e.tagName, (e as unknown as HTMLLinkElement).rel, (e as unknown as HTMLLinkElement).href]), [['link', 'stylesheet', 'fox://component/a.skin/skin.css']]);
  // 显示在普通窗口里的页面带棋盘格的底，其余的不带
  assert.ok(fakeDocument.documentElement.classes.includes('fox-preview'));
  await open('panel', panelPlan(rootWith([])));
  assert.deepEqual([fakeDocument.documentElement.classes, fakeDocument.head.children], [[], []]);
});

test('面板页面的 ctx.panel：宽高取自计划，修改经宿主确认后写到根元素；显示状态、显示方的消息、组件的状态由宿主推送；深色和收起交给宿主', async () => {
  let ctx: PageContext | undefined;
  const { root } = await open('panel', panelPlan(rootWith([], c => { ctx = c; }), { visible: false, pieced: true }), LIGHT, { 'a.root': { n: 1 } });
  await until(() => ctx !== undefined);
  const { panel, state } = ctx ?? assert.fail('根组件没有加载');
  const size = (): unknown[] => [panel.width, panel.height, root.style['width'], root.style['height']];
  assert.deepEqual([panel.id, panel.preview, panel.pieced, panel.visible, state.value.value, size()], ['a.panel', false, true, false, { n: 1 }, [600, 400, '600px', '400px']]);
  panel.resize(934);
  await until(() => panel.width === 934);
  await nextTick();
  assert.deepEqual(size(), [934, 400, '934px', '400px']);
  panel.resize();
  panel.setDark(true);
  panel.hide();
  assert.deepEqual(calls, [['resize', 934, null], ['resize', null, null], ['setDark', true], ['hide']]);

  push.visible(true);
  push.state('a.root', { n: 2 });
  const signals: unknown[] = [];
  const off = panel.onSignal(data => { signals.push(data); });
  push.signal({ kind: 'enter' });
  off();
  push.signal({ kind: 'leave' });
  assert.deepEqual([panel.visible, state.value.value, signals], [true, { n: 2 }, [{ kind: 'enter' }]]);

  assert.equal(panel.selected('layout'), null);
  panel.select('layout', 'a.nine');
  assert.equal(panel.selected('layout'), 'a.nine');
  panel.select('layout', null);
  assert.equal(panel.selected('layout'), null);
});

// 打开一页，返回根组件得到的 ctx.panel；根组件带有 parts 各插槽的元素
async function openParts(parts: PanelPagePlan['parts']): Promise<PanelPageService> {
  let ctx: PageContext | undefined;
  await open('panel', panelPlan(rootWith(Object.keys(parts), c => { ctx = c; }), { parts }));
  await until(() => ctx !== undefined);
  return (ctx ?? assert.fail('根组件没有加载')).panel;
}
const partOf = (id: string): PageComponent => code(id, () => undefined);

test('面板页面的插槽名为 constructor 时：没有部件则为空数组，未指定当前使用的部件则为 null', async () => {
  const panel = await openParts({ layout: [partOf('a.one')] });
  assert.deepEqual([panel.parts('constructor'), panel.selected('constructor')], [[], null]);
  assert.deepEqual([panel.parts('layout').map(p => p.id), panel.parts('none'), panel.selected('layout')], [['a.one'], [], null]);
});

test('面板页面的插槽名为 constructor 时：读到这个插槽的部件；当前使用的部件首次指定、更换和取消时均通知读取它的一方', async () => {
  const panel = await openParts({ constructor: [partOf('a.one'), partOf('a.two')], layout: [] });
  assert.deepEqual(panel.parts('constructor').map(p => [p.id, p.slot]), [['a.one', 'constructor'], ['a.two', 'constructor']]);

  const seen: (string | null)[] = [];
  const stop = watchSyncEffect(() => { seen.push(panel.selected('constructor')); });
  panel.select('constructor', 'a.two');
  panel.select('layout', 'a.nine');
  panel.select('constructor', 'a.one');
  panel.select('constructor', null);
  stop();
  assert.deepEqual([seen, panel.selected('layout')], [[null, 'a.two', 'a.one', null], 'a.nine']);
});

// 播放过的各段声音的长度(毫秒)
const played: number[] = [];
const RATE = 48000;
class FakeAudioContext {
  readonly sampleRate = RATE;
  readonly destination = {};
  createBuffer(_channels: number, length: number): object {
    return { length, copyToChannel: () => undefined };
  }

  createBufferSource(): object {
    const source = {
      buffer: { length: 0 }, playbackRate: { value: 1 }, connect: (to: object) => to,
      start: () => { played.push(source.buffer.length / RATE * 1000); },
    };
    return source;
  }

  createGain(): object {
    return { gain: { value: 1 }, connect: (to: object) => to };
  }
}

test('面板页面的按键音：计划的 sound 为真时按下可用的按钮响一声，带 data-strong 的按钮声音更长；为假时不响；计划变化后重新打开的页面随之改变', async () => {
  Object.assign(globalThis, { AudioContext: FakeAudioContext });
  // 打开一页，依次按下普通按钮里的文字、大键、停用的按钮、按钮以外的元素，返回响过的各声的长度
  const press = async (sound: boolean): Promise<number[]> => {
    played.length = 0;
    const { root } = await open('panel', panelPlan(rootWith([]), { sound }));
    const [key, strong, off, text, plain] = [new FakeElement('button'), new FakeElement('button'), new FakeElement('button'), new FakeElement('span'), new FakeElement('div')];
    strong.dataset['strong'] = '';
    off.disabled = true;
    key.append(text);
    root.append(key, strong, off, plain);
    for (const target of [text, strong, off, plain]) fakeDocument.fire('mousedown', { target, button: 0 });
    return [...played];
  };
  assert.deepEqual(await press(true), [45, 60]);
  assert.deepEqual(await press(false), []);
  assert.deepEqual(await press(true), [45, 60]);
});

test('面板页面的弹层：放在弹层容器里，指定了区域时与根组件的该区域重合；点击空白处或调用关闭函数时关闭并清理一次，dismiss 为假时点击空白处不关闭', async () => {
  let ctx: PageContext | undefined;
  const { root, overlay } = await open('panel', panelPlan(rootWith([], c => { ctx = c; }, ['overlay'])));
  await until(() => ctx !== undefined);
  const layers = (): FakeElement[] => overlay?.children ?? assert.fail('没有弹层容器');
  const { overlay: service } = ctx ?? assert.fail('根组件没有加载');
  const body = new FakeElement('div');
  body.dataset['region'] = 'body';
  body.rect = { left: 10, top: 20, width: 300, height: 200 };
  root.append(body);
  const closed: string[] = [];
  const render = (name: string) => (el: HTMLElement) => {
    fake(el).append(new FakeElement('span'));
    return () => { closed.push(name); };
  };
  service.open(render('sheet'), { cover: 'body' });
  const [layer] = layers();
  assert.deepEqual([layer?.className, layer?.children.length, { ...layer?.style }], ['fox-layer', 1, { left: '10px', top: '20px', width: '300px', height: '200px' }]);
  layer?.fire('mousedown', { target: layer.children[0] });
  assert.deepEqual([layers().length, closed], [1, []]);
  layer?.fire('mousedown');
  assert.deepEqual([layers().length, closed], [0, ['sheet']]);

  const close = service.open(render('fixed'), { dismiss: false });
  const [fixed] = layers();
  assert.deepEqual({ ...fixed?.style }, {});
  fixed?.fire('mousedown');
  assert.equal(layers().length, 1);
  close();
  close();
  assert.deepEqual([layers().length, closed], [0, ['sheet', 'fixed']]);
});

test('面板页面：可滚动的区域支持按住拖动滚动', async () => {
  const { root } = await open('panel', panelPlan(rootWith([])));
  const list = new FakeElement('div');
  Object.assign(list, { scrollHeight: 1000, clientHeight: 200 });
  list.style['overflowY'] = 'auto';
  const item = new FakeElement('button');
  list.append(item);
  root.append(list);
  const at = (clientY: number): object => ({ target: item, button: 0, buttons: 1, clientX: 50, clientY, preventDefault: () => undefined });
  fakeDocument.fire('mousedown', at(150));
  fakeDocument.fire('mousemove', at(90));
  assert.equal(list.scrollTop, 60);
  fakeDocument.fire('mouseup', at(90));
});

const canvasPlan = (component: CodeComponent): CanvasPlan => ({ kind: 'canvas', id: component.id, component, remotes: [] });

test('画布页面：只加载计划里的一个入口，它的元素是整页的根元素；全局服务只有 i18n，没有 panel、overlay，也没有拖动滚动；外观来自宿主并随之变化', async () => {
  let ctx: CanvasContext | undefined;
  const { root, overlay } = await open('canvas', canvasPlan(code('a.sheet', c => {
    ctx = c;
    c.effect(() => c.slot.mount(el => { fake(el).append(new FakeElement('p')); }));
  }, ['i18n'])), { dark: true, locale: 'en' });
  const own = ctx ?? assert.fail('入口没有加载');
  const { slot, i18n, id, config } = own;
  assert.deepEqual([id, config, fake(slot.el) === root, root.children.map(e => e.tagName), overlay], ['a.sheet', { n: plugins.length - 1 }, true, ['p'], null]);
  assert.deepEqual([hostServices(own), own.get('panel')], [['i18n'], undefined]);
  assert.equal(fakeDocument.count('mousedown'), 0);
  assert.deepEqual([fakeDocument.documentElement.lang, root.lang, root.classes, i18n.text({ 'zh-Hans': '译文', en: 'Text' })], ['en', 'en', ['fox-canvas', 'fox-theme', 'dark'], 'Text']);
  push.look(LIGHT);
  await nextTick();
  assert.deepEqual([fakeDocument.documentElement.lang, root.lang, root.classes, i18n.text({ 'zh-Hans': '译文', en: 'Text' })], ['zh-Hans', 'zh-Hans', ['fox-canvas', 'fox-theme'], '译文']);
  assert.deepEqual(calls, []);
});

test('画布页面：入口加载出错时记一行日志，页面仍打开', async t => {
  t.mock.method(console, 'error', () => undefined);
  const { root } = await open('canvas', canvasPlan(code('a.sheet', () => { throw new Error('bad sheet'); })));
  assert.deepEqual([calls, root.children], [[['log', 'a.sheet', 'page load failed: bad sheet', 'error']], []]);
});

test('面板页面和画布页面：取得的计划属于另一种页面时抛出，不加载计划里的组件', async () => {
  const loaded: string[] = [];
  const entry = code('a.any', () => { loaded.push('a.any'); });
  await assert.rejects(open('panel', canvasPlan(entry)), { message: '这一页不是面板页面' });
  await assert.rejects(open('canvas', panelPlan(entry)), { message: '这一页不是画布页面' });
  assert.deepEqual([loaded, calls], [[], []]);
});
