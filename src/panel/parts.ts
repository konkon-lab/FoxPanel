// 面板页面中各插槽部件的挂载方式及加载失败组件的标记方式：每个部件一个元素，根组件里出现对应的插槽元素(data-slot)时放进去，第一次放进去时加载它。
// 根组件等待服务、延迟渲染插槽时仍可挂载；始终无插槽元素的部件在一段时间后记录一行日志。
// 查找插槽、加载、监听根组件变化、计时均由调用方提供，此处不访问页面的全局对象。

import { WAIT_LOG_MS } from '../shared/component-services.ts';
import type { PageComponent } from '../shared/types.ts';
import { isObject } from '../shared/util.ts';

// 部件报的想要的大小(ctx.slot.prefer)收窄：宽高是有限的正数才留(取整)，一项都不剩时为 null
export function partSize(raw: unknown): { width?: number; height?: number } | null {
  const side = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);
  const width = isObject(raw) ? side(raw['width']) : undefined;
  const height = isObject(raw) ? side(raw['height']) : undefined;
  if (width === undefined && height === undefined) return null;
  return { ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) };
}

// 部件的元素的类名：fox-part 和 fox-<插槽名>(皮肤按它们选部件)
export const partClass = (slot: string): string => `fox-part fox-${slot}`;

// 部件的元素里用到的部分：它所在的元素(没放进去时为 null)
export interface PartElement {
  readonly parentElement: unknown;
}

// 一个要挂的部件：进哪个插槽、它的元素、加载过没有
export interface PartMount<E extends PartElement> {
  slot: string;
  el: E;
  component: PageComponent;
  loaded: boolean;
}

export interface PartsDeps<E extends PartElement> {
  find(slot: string): { append(el: E): void } | null;   // 根组件里这个插槽的元素；还没有时为 null
  load(component: PageComponent, el: E): void;          // 加载一个部件，el 是它的元素
  observe(changed: () => void): () => void;             // 根组件内容每次变化时调用 changed；返回停止监听的函数
  later(fn: () => void, ms: number): void;              // 过 ms 毫秒调 fn
  warn(component: string, text: string): void;          // 记一行警告日志，来源是这个组件
}

// 部件的元素放进各自的插槽元素(已经在里面的不动)，第一次放进去时加载；返回是不是都放好了
export function placeParts<E extends PartElement>(mounts: readonly PartMount<E>[], deps: Pick<PartsDeps<E>, 'find' | 'load'>): boolean {
  for (const m of mounts) {
    const where = deps.find(m.slot);
    if (!where || m.el.parentElement === where) continue;
    where.append(m.el);
    if (m.loaded) continue;
    m.loaded = true;
    deps.load(m.component, m.el);
  }
  return mounts.every(m => m.el.parentElement !== null);
}

// 加载失败的标记用的类名
export const FAILED_CLASS = 'fox-notice fox-failed';

// 标记的元素里用到的部分
export interface MarkElement {
  className: string;
  textContent: string | null;
}

// 组件加载失败时在它的元素里放的标记(原因在运行日志里)：警示号加组件的名字，换掉元素里原有的内容。
// name 给出名字；follow 使一段代码在其依赖的数据变化时重新执行(界面语言变化时标记上的名字同步更新)
export function markFailed<M extends MarkElement>(el: { replaceChildren(...nodes: NoInfer<M>[]): void }, name: () => string, deps: { create(): M; follow(fn: () => void): void }): void {
  const mark = deps.create();
  mark.className = FAILED_CLASS;
  deps.follow(() => { mark.textContent = `⚠ ${name()}`; });
  el.replaceChildren(mark);
}

// 一直没有插槽元素的部件记进日志的那一行
export const noSlotText = (slot: string): string => `not loaded: the panel has no element for slot ${slot}`;

// 挂载部件：立即放置一次；根组件内容变化时重新放置，直至全部放置完成。过 WAIT_LOG_MS 还没加载的部件各记一行警告
export function mountParts<E extends PartElement>(mounts: readonly PartMount<E>[], deps: PartsDeps<E>): void {
  let stop = (): void => {};
  let done = false;
  const place = (): void => {
    if (done || !placeParts(mounts, deps)) return;
    done = true;
    stop();
  };
  stop = deps.observe(place);
  place();
  deps.later(() => {
    for (const m of mounts) if (!m.loaded) deps.warn(m.component.id, noSlotText(m.slot));
  }, WAIT_LOG_MS);
}
