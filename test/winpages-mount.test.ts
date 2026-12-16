// 把日志框和依赖图挂载到模拟渲染器上测试(无 DOM)：.vue 由下方的加载钩子即时编译，节点为普通对象，事件通过调用节点上登记的处理函数触发。
// 这个文件同时是组件代码里的 @konkon-lab/foxpanel-window，所以组件在各测试里用 await import() 加载。
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { createRenderer, h, markRaw, reactive, ref, shallowRef, type Component } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import type { WindowComponentsService } from '@konkon-lab/foxpanel-sdk';
import { comps } from '../components/_shared/window/components-service.ts';
import { textOf as textIn } from '../src/shared/manifest.ts';
import { defineMessages } from '../src/shared/messages.ts';
import type { ComponentRow, Locale, LogEntry } from '../src/shared/types.ts';

// 组件从 @konkon-lab/foxpanel-window 获取的接口：t 返回「语言 键 各参数」，openComponent 仅记录跳转目标组件
export { defineMessages, textIn as textOf };
export const locale = ref<Locale>('zh-Hans');
export const t = (key: string, params: Readonly<Record<string, string | number>> = {}): string => [locale.value, key, ...Object.values(params)].join(' ');
export const store = reactive({ comps: { rows: [] as ComponentRow[] } });
export const opened: string[] = [];
export const openComponent = (id: string): void => { opened.push(id); };

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@konkon-lab/foxpanel-window') return { url: import.meta.url, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  // .vue 编译为模块：脚本与模板合并为一个组件，忽略样式
  load(url, context, nextLoad) {
    if (!url.endsWith('.vue')) return nextLoad(url, context);
    const filename = fileURLToPath(url);
    const { descriptor } = parse(fs.readFileSync(filename, 'utf8'), { filename });
    const { content } = compileScript(descriptor, { id: filename, inlineTemplate: true });
    return { format: 'module', source: transformSync(content, { loader: 'ts' }).code, shortCircuit: true };
  },
});

// 模拟节点：props 为渲染器传入的属性和事件处理函数，style 供 v-show 写入 display，三个 scroll 数值用于日志框的底部吸附
interface FakeNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  style: Record<string, string>;
  children: FakeNode[];
  parent: FakeNode | null;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}
const node = (tag: string, text = ''): FakeNode => ({ tag, text, props: {}, style: {}, children: [], parent: null, scrollTop: 0, scrollHeight: 0, clientHeight: 0 });
function detach(n: FakeNode): void {
  const siblings = n.parent?.children;
  if (siblings) siblings.splice(siblings.indexOf(n), 1);
  n.parent = null;
}
const { render } = createRenderer<FakeNode, FakeNode>({
  createElement: tag => node(tag),
  createText: text => node('#text', text),
  createComment: text => node('#comment', text),
  setText: (n, text) => { n.text = text; },
  setElementText: (n, text) => { Object.assign(n, { text, children: [] }); },
  insert(n, parent, anchor) {
    detach(n);
    n.parent = parent;
    const at = anchor ? parent.children.indexOf(anchor) : -1;
    parent.children.splice(at < 0 ? parent.children.length : at, 0, n);
  },
  remove: detach,
  parentNode: n => n.parent,
  nextSibling: n => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  patchProp(n, key, _prev, next) {
    if (next === null || next === undefined) delete n.props[key];
    else n.props[key] = next;
  },
});

// 每个测试结束时执行的清理操作，按登记的逆序执行
const undo: (() => void)[] = [];
afterEach(() => {
  while (undo.length) undo.pop()?.();
});

// 挂载一个组件(每次重绘时重新读取 props)，返回容器；测试结束时卸载
function mount(component: Component, props: () => Record<string, unknown> = () => ({})): FakeNode {
  const root = node('root');
  render(h({ render: () => h(component, props()) }), root);
  undo.push(() => render(null, root));
  return root;
}
// 等待队列中的重绘和监听执行完毕
const flush = (): Promise<void> => new Promise(r => setImmediate(r));
// 带这个 class 的节点，按文档顺序
function byClass(n: FakeNode, name: string): FakeNode[] {
  const own = typeof n.props['class'] === 'string' && n.props['class'].split(' ').includes(name) ? [n] : [];
  return [...own, ...n.children.flatMap(c => byClass(c, name))];
}
const textOf = (n: FakeNode): string => (n.tag === '#comment' ? '' : n.text + n.children.map(textOf).join(''));
// 调节点上记的事件处理函数
function fire(n: FakeNode, name: string, event: unknown = {}): void {
  const handler = n.props[name];
  assert.equal(typeof handler, 'function', `节点上没有 ${name}`);
  (handler as (e: unknown) => void)(event);
}
// 加载一个 .vue 组件(路径相对这个文件)
async function load(file: string): Promise<Component> {
  return (await import(file) as { default: Component }).default;
}

// ---- 日志框 ----

// 一行日志；drawn 记录每一行的渲染次数(每次渲染读取一次该行内容)
const drawn = new Map<number, number>();
function line(id: number, source = 'yanuo.demo'): LogEntry {
  return markRaw({
    id, level: 'info' as const, source, time: new Date(2026, 10, 20, 12, 0, id).getTime(),
    get text() {
      drawn.set(id, (drawn.get(id) ?? 0) + 1);
      return `sent: ${id}`;
    },
  });
}
const total = (): number => [...drawn.values()].reduce((a, b) => a + b, 0);

test('日志框：每行的内容和分段；头部裁剪、尾部新增行时，保留的行不重绘', async () => {
  const LogLines = await load('../components/window-logs/src/LogLines.vue');
  drawn.clear();
  store.comps.rows = [];
  const lines = shallowRef([1, 2, 3, 4, 5].map(id => line(id)));
  const root = mount(LogLines, () => ({ lines: lines.value }));
  const rows = (): string[] => byClass(root, 'll').map(textOf);
  assert.deepEqual(rows(), [1, 2, 3, 4, 5].map(id => `2026-11-20 12:00:0${id}[I]demosent: ${id}`));
  assert.deepEqual(byClass(root, 'll').map(n => [n.props['class'], n.props['style']]).at(0), ['ll info', { '--src': '#9fd38a' }]);
  assert.deepEqual(byClass(root, 'hot').map(textOf).slice(0, 2), [' 1', ' 2']);
  assert.equal(total(), 5);

  // 行数达到上限：头部裁剪两行，尾部新增两行
  lines.value = [...lines.value.slice(2), line(6), line(7)];
  await flush();
  assert.deepEqual(rows().map(r => r.slice(-1)), ['3', '4', '5', '6', '7']);
  assert.deepEqual([3, 4, 5, 6, 7].map(id => drawn.get(id)), [1, 1, 1, 1, 1]);

  // 内容没变的一组新数组：一行都不重画
  lines.value = [...lines.value];
  await flush();
  assert.equal(total(), 7);
});

test('日志框：来源为列表中的组件时显示跳转箭头(compact 时不显示)，文字随界面语言切换', async () => {
  const LogLines = await load('../components/window-logs/src/LogLines.vue');
  drawn.clear();
  opened.length = 0;
  store.comps.rows = [];
  locale.value = 'zh-Hans';
  const compact = ref(false);
  const lines = shallowRef([line(1), line(2, ''), line(3, 'yanuo.other')]);
  const root = mount(LogLines, () => ({ lines: lines.value, compact: compact.value }));
  assert.equal(byClass(root, 'go').length, 0);
  assert.equal(textOf(byClass(root, 'll')[1]!), '2026-11-20 12:00:02[I]hostsent: 2');

  // 列表中加入该组件后：仅该组件的行重绘
  store.comps.rows = [{ id: 'yanuo.demo' } as ComponentRow];
  await flush();
  const [go] = byClass(root, 'go');
  assert.equal(byClass(root, 'go').length, 1);
  assert.equal(go?.parent, byClass(root, 'll')[0]);
  assert.deepEqual([go?.props['title'], go?.props['aria-label']], ['zh-Hans log.goto demo', 'zh-Hans log.goto demo']);
  assert.deepEqual([1, 2, 3].map(id => drawn.get(id)), [2, 1, 1]);
  fire(go!, 'onClick');
  assert.deepEqual(opened, ['yanuo.demo']);

  locale.value = 'en';
  await flush();
  assert.equal(byClass(root, 'go')[0]?.props['title'], 'en log.goto demo');

  compact.value = true;
  await flush();
  assert.equal(byClass(root, 'go').length, 0);
  assert.equal(byClass(root, 'term')[0]?.props['class'], 'term compact');
});

test('日志框：显示的最后一行变化时才滚动到底部；内容未变或用户已向上滚动时保持位置', async () => {
  const LogLines = await load('../components/window-logs/src/LogLines.vue');
  locale.value = 'zh-Hans';
  const lines = shallowRef([line(1), line(2), line(3)]);
  const root = mount(LogLines, () => ({ lines: lines.value }));
  const [box] = byClass(root, 'term');
  assert.ok(box);
  await flush();
  // 框高 220，内容高 500，位于顶部(未滚动)
  Object.assign(box, { scrollHeight: 500, clientHeight: 220, scrollTop: 0 });

  // 其他来源产生日志：筛选结果仍为这三行，仅数组为新对象
  lines.value = [...lines.value];
  await flush();
  assert.equal(box.scrollTop, 0);

  lines.value = [...lines.value, line(4)];
  await flush();
  assert.equal(box.scrollTop, 500);

  // 行数到上限：行数不变，最后一行是新的
  box.scrollTop = 0;
  lines.value = [...lines.value.slice(1), line(5)];
  await flush();
  assert.equal(box.scrollTop, 500);

  // 用户向上滚动后，新增行时保持位置；滚动回距底部 24 像素以内时恢复自动滚动
  box.scrollTop = 100;
  fire(box, 'onScroll');
  lines.value = [...lines.value, line(6)];
  await flush();
  assert.equal(box.scrollTop, 100);
  box.scrollTop = 270;
  fire(box, 'onScroll');
  lines.value = [...lines.value, line(7)];
  await flush();
  assert.equal(box.scrollTop, 500);

  // 一行都没有时显示空的提示
  lines.value = [];
  await flush();
  assert.deepEqual(byClass(root, 'empty').map(textOf), ['zh-Hans log.empty']);
});

// ---- 依赖图 ----

// 依赖图使用的浏览器接口：动画帧存入 frames 队列，由测试逐帧执行；尺寸监听和 window 事件由测试触发
function fakeBrowser(): { frames: (() => void)[]; play(): void; resize(width: number, height: number): void; emit(type: string): void } {
  const frames: (() => void)[] = [];
  const observers: ((entries: { contentRect: { width: number; height: number } }[]) => void)[] = [];
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const fakes: Record<string, unknown> = {
    requestAnimationFrame(step: (time: number) => void): number {
      return frames.push(() => step(0));
    },
    cancelAnimationFrame(): void {
      frames.length = 0;
    },
    ResizeObserver: class {
      constructor(report: (typeof observers)[number]) {
        observers.push(report);
      }

      observe(): void {}
      disconnect(): void {}
    },
    window: {
      addEventListener(type: string, fn: (e: unknown) => void): void {
        listeners.set(type, (listeners.get(type) ?? new Set()).add(fn));
      },
      removeEventListener(type: string, fn: (e: unknown) => void): void {
        listeners.get(type)?.delete(fn);
      },
    },
  };
  const globals = globalThis as Record<string, unknown>;
  const before = Object.keys(fakes).map(k => [k, Object.getOwnPropertyDescriptor(globals, k)] as const);
  for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globals, k, { value: v, configurable: true, writable: true });
  undo.push(() => {
    for (const [k, d] of before) {
      if (d) Object.defineProperty(globals, k, d);
      else delete globals[k];
    }
  });
  return {
    frames,
    // 逐帧执行，直至模拟停止且队列中没有待执行的帧
    play() {
      for (let n = 0; frames.length; n++) {
        assert.ok(n < 5000, '模拟应当自己停下');
        frames.shift()?.();
      }
    },
    resize: (width, height) => { for (const report of observers) report([{ contentRect: { width, height } }]); },
    emit: type => { for (const fn of listeners.get(type) ?? []) fn({}); },
  };
}

// 两个分组各四个组件；a1 提供服务，b1 用它
function running(): WindowComponentsService {
  const row = (id: string, more: Partial<ComponentRow> = {}): ComponentRow => ({ id, active: true, ...more }) as ComponentRow;
  const group = (key: string, rows: ComponentRow[]): unknown => ({ key, title: key, rows });
  return {
    tree: [
      group('a', [row('a1', { provides: ['svc'] }), row('a2'), row('a3'), row('a4')]),
      group('b', [row('b1', { requires: [{ name: 'svc', id: 'a1', on: true }] }), row('b2'), row('b3'), row('b4')]),
    ],
  } as unknown as WindowComponentsService;
}
const pointer = { clientX: 10, clientY: 20, preventDefault(): void {} };

test('依赖图：拖动后在连线上松开，连线的提示框保持显示；在空白处松开，高亮和提示框隐藏', async t => {
  const browser = fakeBrowser();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  locale.value = 'zh-Hans';
  comps.value = running();
  const root = mount(await load('../components/window-deps/src/DepsPage.vue'));
  await flush();
  const [tip] = byClass(root, 'tip');
  const [page] = byClass(root, 'page');
  const a1 = byClass(root, 'node')[2];
  const toA1 = byClass(root, 'link')[1];   // 分组 a → a1
  assert.ok(tip && page && a1 && toA1?.children[0]);
  assert.equal(tip.style['display'], 'none');

  // 按住 a1 拖离原位，移动到与其相连的连线上松开
  fire(a1, 'onMouseenter', pointer);
  fire(a1, 'onMousedown', pointer);
  fire(a1, 'onMouseleave', pointer);
  fire(toA1.children[0], 'onMouseenter', pointer);
  browser.emit('mouseup');
  t.mock.timers.tick(300);
  await flush();
  assert.notEqual(tip.style['display'], 'none');
  assert.equal(textOf(tip), 'zh-Hans deps.tipCall Group [a] a1');
  assert.equal(toA1.props['class'], 'link hot');

  // 离开连线：提示框在 300 毫秒后隐藏，高亮取消
  fire(toA1.children[0], 'onMouseleave', pointer);
  t.mock.timers.tick(300);
  await flush();
  assert.equal(tip.style['display'], 'none');
  assert.equal(page.props['class'], 'page');

  // 按住 a1 拖到空白处松手
  fire(a1, 'onMouseenter', pointer);
  fire(a1, 'onMousedown', pointer);
  fire(a1, 'onMouseleave', pointer);
  await flush();
  assert.equal(a1.props['class'], 'node hot');
  assert.notEqual(tip.style['display'], 'none');
  browser.emit('mouseup');
  t.mock.timers.tick(300);
  await flush();
  assert.equal(tip.style['display'], 'none');
  assert.equal(page.props['class'], 'page');
  assert.equal(byClass(root, 'hot').length, 0);
});

test('依赖图：首次获得画布尺寸时执行一次收拢；此后尺寸变化时已停止的图保持不变，新的宽高在下次建图时生效', async () => {
  const browser = fakeBrowser();
  comps.value = running();
  const root = mount(await load('../components/window-deps/src/DepsPage.vue'));
  const [svg] = byClass(root, 'page')[0]?.children ?? [];
  assert.ok(svg);
  // 节点外框的宽高比(viewBox 四周各留了 100)
  const shape = async (): Promise<number> => {
    await flush();
    const [, , width = 0, height = 0] = String(svg.props['viewBox']).split(' ').map(Number);
    return (width - 200) / (height - 200);
  };
  browser.play();

  browser.resize(600, 600);
  assert.equal(browser.frames.length, 1);
  browser.play();
  const square = await shape();

  browser.resize(1800, 300);
  assert.equal(browser.frames.length, 0);
  assert.equal(await shape(), square);

  comps.value = running();
  await flush();
  assert.equal(browser.frames.length, 1);
  browser.play();
  const wide = await shape();
  assert.ok(wide > square * 1.5, `方画布 ${square}，宽画布 ${wide}`);
});
