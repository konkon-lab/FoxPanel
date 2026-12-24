// 测试的辅助模块：把 .vue 组件挂载到模拟渲染器上(无 DOM)。导入它之后加载的 .vue 即时编译，节点为普通对象，事件通过调用节点上登记的处理函数触发。
import { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { createRenderer, h, type Component } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';

registerHooks({
  // .vue 编译为模块：脚本与模板合并为一个组件，忽略样式
  load(url, context, nextLoad) {
    if (!url.endsWith('.vue')) return nextLoad(url, context);
    const filename = fileURLToPath(url);
    const { descriptor } = parse(fs.readFileSync(filename, 'utf8'), { filename });
    const { content } = compileScript(descriptor, { id: filename, inlineTemplate: true });
    return { format: 'module', source: transformSync(content, { loader: 'ts' }).code, shortCircuit: true };
  },
});

// 模拟节点：props 为渲染器传入的属性和事件处理函数，style 供 v-show 写入 display，value 和 addEventListener 供输入框的 v-model
// (登记的监听也记在 props 里，如 input 记为 onInput)，三个 scroll 数值用于日志框的底部吸附
export interface FakeNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  style: Record<string, string>;
  children: FakeNode[];
  parent: FakeNode | null;
  value: string;
  addEventListener(type: string, handler: unknown): void;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}
const node = (tag: string, text = ''): FakeNode => ({
  tag, text, props: {}, style: {}, children: [], parent: null, value: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0,
  addEventListener(type, handler) { this.props[`on${type.charAt(0).toUpperCase()}${type.slice(1)}`] = handler; },
});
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
export const undo: (() => void)[] = [];
afterEach(() => {
  while (undo.length) undo.pop()?.();
});

// 挂载一个组件(每次重绘时重新读取 props)，返回容器；测试结束时卸载
export function mount(component: Component, props: () => Record<string, unknown> = () => ({})): FakeNode {
  const root = node('root');
  render(h({ render: () => h(component, props()) }), root);
  undo.push(() => render(null, root));
  return root;
}
// 等待队列中的重绘和监听执行完毕
export const flush = (): Promise<void> => new Promise(r => setImmediate(r));
// 带这个 class 的节点，按文档顺序
export function byClass(n: FakeNode, name: string): FakeNode[] {
  const own = typeof n.props['class'] === 'string' && n.props['class'].split(' ').includes(name) ? [n] : [];
  return [...own, ...n.children.flatMap(c => byClass(c, name))];
}
export const textOf = (n: FakeNode): string => (n.tag === '#comment' ? '' : n.text + n.children.map(textOf).join(''));
// 这种标签的节点，按文档顺序
export const byTag = (n: FakeNode, tag: string): FakeNode[] => [...(n.tag === tag ? [n] : []), ...n.children.flatMap(c => byTag(c, tag))];
// 调节点上记的事件处理函数
export function fire(n: FakeNode, name: string, event: unknown = {}): void {
  const handler = n.props[name];
  assert.equal(typeof handler, 'function', `节点上没有 ${name}`);
  (handler as (e: unknown) => void)(event);
}
// 在用 v-model 的输入框里输入文字
export function type(input: FakeNode, text: string): void {
  input.value = text;
  fire(input, 'onInput', { target: input });
}
// 加载一个 .vue 组件(路径相对这个文件)
export async function load(file: string): Promise<Component> {
  return (await import(file) as { default: Component }).default;
}
