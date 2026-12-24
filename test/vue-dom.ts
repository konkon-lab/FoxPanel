// 在 node 里挂载 .vue 组件：一套模拟的 DOM(只有 Vue 的运行时和键盘部件用到的部分)，和把 .vue 编译成模块的加载钩子(不处理样式)。
// Vue 在加载时读取 document：测试文件把这个文件放在第一条导入，组件用 import() 加载。

import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileScript, parse } from 'vue/compiler-sfc';

export class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  nodeValue: string;

  constructor(text = '') {
    this.nodeValue = text;
  }

  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  get textContent(): string {
    return this.childNodes.length ? this.childNodes.map(n => n.textContent).join('') : this.nodeValue;
  }

  set textContent(text: string) {
    this.childNodes = [];
    if (text) this.insertBefore(new FakeNode(text), null);
  }

  insertBefore(node: FakeNode, before: FakeNode | null): void {
    node.parentNode?.removeChild(node);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parentNode = this;
  }

  removeChild(node: FakeNode): void {
    this.childNodes = this.childNodes.filter(n => n !== node);
    node.parentNode = null;
  }
}

type Listener = (e: object) => void;

// 事件的监听和触发；不冒泡
class Target extends FakeNode {
  private readonly listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(fn));
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  // 在它身上监听着 type 的函数个数
  count(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  fire(type: string): void {
    for (const fn of [...this.listeners.get(type) ?? []]) fn({ type, target: this, currentTarget: this });
  }
}

export class FakeElement extends Target {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, unknown>;
  className = '';
  innerHTML = '';     // 只保存文字，不建子元素
  disabled = false;
  hidden = false;
  clientWidth = 0;
  clientHeight = 0;
  offsetLeft = 0;
  offsetTop = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  rect = { left: 0, top: 0 };   // getBoundingClientRect 的结果

  constructor(tag: string) {
    super();
    this.tagName = tag;
    const style: Record<string, unknown> = {};
    Object.defineProperty(style, 'setProperty', { value: (name: string, value: string) => { style[name] = value; } });   // 不可枚举
    this.style = style;
  }

  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  setAttribute(name: string, value: unknown): void {
    this.attrs.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'style') for (const prop of Object.keys(this.style)) Reflect.deleteProperty(this.style, prop);
  }

  getBoundingClientRect(): { left: number; top: number } {
    return this.rect;
  }

  get children(): FakeElement[] {
    return this.childNodes.filter(n => n instanceof FakeElement);
  }

  get classes(): string[] {
    return this.className.split(' ').filter(Boolean);
  }

  // 自己下面的全部元素，自上而下
  all(): FakeElement[] {
    return this.childNodes.flatMap(n => (n instanceof FakeElement ? [n, ...n.all()] : []));
  }

  // 自己下面类名含 name 的元素
  byClass(name: string): FakeElement[] {
    return this.all().filter(e => e.classes.includes(name));
  }
}

class FakeSvg extends FakeElement {}

class FakeDocument extends Target {
  readonly fonts = new Target();

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeSvg(tag);
  }

  createTextNode(text: string): FakeNode {
    return new FakeNode(text);
  }

  createComment(): FakeNode {
    return new FakeNode();
  }
}

export const fakeDocument = new FakeDocument();
export const fakeWindow = { innerHeight: 490 };

Object.assign(globalThis, {
  document: fakeDocument,
  window: fakeWindow,
  Element: FakeElement,
  HTMLElement: FakeElement,
  SVGElement: FakeSvg,
  getComputedStyle: () => ({ rowGap: '0', paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0' }),
  ResizeObserver: class {
    observe(): void { /* 大小不变 */ }
    disconnect(): void { /* 没有要停的 */ }
  },
});

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.vue')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { descriptor, errors } = parse(fs.readFileSync(file, 'utf8'), { filename: file });
    if (errors[0]) throw errors[0];
    return { format: 'module-typescript', source: compileScript(descriptor, { id: file, inlineTemplate: true }).content, shortCircuit: true };
  },
});
