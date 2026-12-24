// 在 node 里挂载 .vue 组件、运行面板页面和画布页面的宿主：一套模拟的 DOM(只有 Vue 的运行时、键盘部件和页面宿主用到的部分)，
// 和把 .vue 编译成模块的加载钩子(不处理样式，.css 按空模块加载)。
// Vue 在加载时读取 document：测试文件把这个文件放在第一条导入，组件和宿主用 import() 加载。

import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileScript, parse } from 'vue/compiler-sfc';

// 正在监视的 MutationObserver
const observers = new Set<FakeMutationObserver>();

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
    for (const observer of observers) observer.changed(this);
  }

  removeChild(node: FakeNode): void {
    this.childNodes = this.childNodes.filter(n => n !== node);
    node.parentNode = null;
    for (const observer of observers) observer.changed(this);
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }
}

// 监视一个元素之下的节点增减：同一轮里的各次变化在微任务里通知一次
class FakeMutationObserver {
  private readonly notify: () => void;
  private target: FakeNode | null = null;
  private queued = false;

  constructor(notify: () => void) {
    this.notify = notify;
  }

  observe(target: FakeNode): void {
    this.target = target;
    observers.add(this);
  }

  disconnect(): void {
    observers.delete(this);
  }

  // at 的子节点有增减
  changed(at: FakeNode): void {
    let node: FakeNode | null = at;
    while (node && node !== this.target) node = node.parentNode;
    if (!node || this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (observers.has(this)) this.notify();
    });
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

  // 移除它身上的全部监听
  unlisten(): void {
    this.listeners.clear();
  }

  // 在它身上监听着 type 的函数个数
  count(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  // more 是事件的其他成员，可另写 target(事件从里面的元素冒泡而来)
  fire(type: string, more: object = {}): void {
    for (const fn of [...this.listeners.get(type) ?? []]) fn({ type, target: this, currentTarget: this, ...more });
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
  scrollLeft = 0;
  scrollTop = 0;
  scrollWidth = 0;
  scrollHeight = 0;
  rect: { left: number; top: number; width?: number; height?: number } = { left: 0, top: 0 };   // getBoundingClientRect 的结果
  readonly classList = {
    toggle: (name: string, on: boolean): void => {
      this.className = [...this.classes.filter(c => c !== name), ...(on ? [name] : [])].join(' ');
    },
  };
  // data- 开头的属性，名字是一个小写单词
  readonly dataset = new Proxy<Record<string, string | undefined>>({}, {
    get: (_, name) => this.attrs.get(`data-${String(name)}`),
    set: (_, name, value) => {
      this.setAttribute(`data-${String(name)}`, value);
      return true;
    },
  });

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

  get id(): string {
    return this.attrs.get('id') ?? '';
  }

  set id(value: string) {
    this.setAttribute('id', value);
  }

  get lang(): string {
    return this.attrs.get('lang') ?? '';
  }

  set lang(value: string) {
    this.setAttribute('lang', value);
  }

  append(...nodes: FakeNode[]): void {
    for (const node of nodes) this.insertBefore(node, null);
  }

  replaceChildren(...nodes: FakeNode[]): void {
    for (const node of this.childNodes) this.removeChild(node);
    this.append(...nodes);
  }

  // 只认「[属性="值"]」这一种选择器
  querySelector(selector: string): FakeElement | null {
    const [, name, value] = /^\[([\w-]+)="([^"]*)"\]$/.exec(selector) ?? [];
    if (name === undefined) throw new Error(`不支持的选择器：${selector}`);
    return this.all().find(e => e.attrs.get(name) === value) ?? null;
  }

  // 自己和各级上级里最近的标签名为 tag 的元素
  closest(tag: string): FakeElement | null {
    return this.tagName === tag ? this : this.parentElement?.closest(tag) ?? null;
  }

  getBoundingClientRect(): FakeElement['rect'] {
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
  title = '';
  readonly fonts = new Target();
  readonly documentElement = new FakeElement('html');
  readonly head = new FakeElement('head');
  readonly body = new FakeElement('body');

  constructor() {
    super();
    this.documentElement.append(this.head, this.body);
  }

  getElementById(id: string): FakeElement | null {
    return this.documentElement.querySelector(`[id="${id}"]`);
  }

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
  getComputedStyle: (el: FakeElement) => ({ rowGap: '0', paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0', overflowX: 'visible', overflowY: 'visible', ...el.style }),
  MutationObserver: FakeMutationObserver,
  ResizeObserver: class {
    observe(): void { /* 大小不变 */ }
    disconnect(): void { /* 没有要停的 */ }
  },
});

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (!url.endsWith('.vue')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { descriptor, errors } = parse(fs.readFileSync(file, 'utf8'), { filename: file });
    if (errors[0]) throw errors[0];
    return { format: 'module-typescript', source: compileScript(descriptor, { id: file, inlineTemplate: true }).content, shortCircuit: true };
  },
});
