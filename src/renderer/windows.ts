// 主窗口的页面组件：按主进程给的计划 import 各组件入口，在 Cordis 子上下文里 plugin；
// 组件用 ctx.window.page 注册页面，侧栏和内容区按注册的页面显示；ctx.window.slot 放外壳和整个窗口上的内容；
// ctx.window.settings 把自己的配置登记到设置页的一节；ctx.window.add 往别的组件经服务给出的登记表里放内容。
// 登记表的排序和整批替换在 ./table.ts；计划变了怎么处理(重新加载哪些组件、什么时候整页重新加载)在 ./plan.ts。

import { markRaw, reactive, type Component } from 'vue';
import { Context } from 'cordis';
import { fox } from './store.ts';
import { define } from './i18n/index.ts';
import { createPlanRunner } from './plan.ts';
import { addTo, beginLoad, endLoad, newTable, type Entry } from './table.ts';
import type { LogLevel, Text } from '../shared/public/base.ts';
import type { CodeComponent } from '../shared/public/fox.ts';
import type { WindowSettingRow } from '../shared/public/window.ts';
import { createBus, importPlugin, storageOver, watchWaiting } from '../shared/component-services.ts';
import { stateRefs } from '../shared/state-refs.ts';
import { errorText, isObject } from '../shared/util.ts';

// 侧栏按 order 从小到大排
export interface RegisteredPage extends Entry {
  id: string;
  title: Text;
  icon: Component;
  component: Component;
}

// 宿主自己画的两处。app：放在整个窗口上(对话框之类)；layout：铺满窗口的外壳(用组件顺序最前的)
const SLOT_TYPES = ['app', 'layout'] as const;
export type SlotType = typeof SLOT_TYPES[number];

export interface RegisteredSlot extends Entry {
  type: SlotType;
  component: Component;
}

// 设置页一节里一个组件的内容：自定义内容 + 本组件配置里的这些键(没写 = 全部) + 组件自行读写的设置项；
// order 是节的顺序，一节里按组件顺序排
export interface RegisteredSettings extends Entry {
  id: string;             // 节 id，同 id 合成一节
  title: Text;
  keys: string[] | null;
  rows: WindowSettingRow[];
  component: Component | null;
}

// 页面 id 已被其他组件占用的页面不予登记；同一个组件再次登记同一个 id 时替换原来的
const pages = newTable<RegisteredPage>({
  same: (a, b) => a.id === b.id,
  fits(p, others) {
    const free = !others.some(x => x.id === p.id);
    if (!free) fox.logWrite(p.owner, `page id ${p.id} is already taken`, 'warn');
    return free;
  },
});
const slots = newTable<RegisteredSlot>();
const settings = newTable<RegisteredSettings>();

export const windows = reactive({
  ready: false,             // 全部组件都加载过一遍
  get pages() { return pages.entries; },
  get slots() { return slots.entries; },
  get settings() { return settings.entries; },
});

type WriteLog = (text: string, level?: LogLevel) => void;

const NOOP = (): void => {};

// 组件登记时传入值的收窄；Vue 组件无法细致校验，非空即接受
const isSlotType = (v: unknown): v is SlotType => (SLOT_TYPES as readonly unknown[]).includes(v);
const isText = (v: unknown): v is Text => typeof v === 'string' || isObject(v);
const isComponent = (v: unknown): v is Component => !!v;
const isRow = (v: unknown): v is WindowSettingRow => isObject(v) && isObject(v['def']) && typeof v['get'] === 'function' && typeof v['set'] === 'function';
const orderOf = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const areaOf = (v: unknown): string => (typeof v === 'string' ? v : '');

const root = new Context();

// 总线：主窗口里的组件之间直接送达，同时经宿主转给组件进程和别的页面
const hub = createBus((channel, data) => fox.busSend(channel, data), (channel, e) => console.error(`bus ${channel}`, e));
fox.onBus(hub.deliver);
const unloads = new Map<string, () => Promise<void>>();   // 组件 id → 卸载它(停掉插件、取消总线监听)

// 各组件的主进程部分发布的状态：组件重新加载时拿到的是同一个响应式的值
const states = stateRefs(fox);

// 加载一个组件：加载期间的登记在加载完成后整批写入登记表(重新加载时旧的登记到这时才被替换)；之后登记的直接进表
async function load(c: CodeComponent, index: number): Promise<void> {
  beginLoad(c.id);
  const log: WriteLog = (text, level) => fox.logWrite(c.id, String(text), level);
  const { bus, close } = hub.open();
  const service = {
    page(v: unknown): () => void {
      const o = isObject(v) ? v : {};
      const { id, title, icon, component } = o;
      if (typeof id !== 'string' || !isText(title) || !isComponent(component) || !isComponent(icon)) return log('invalid page registration', 'warn'), NOOP;
      return pages.add({ id, owner: c.id, title, icon: markRaw(icon), component: markRaw(component), order: orderOf(o['order']), index });
    },
    slot(v: unknown): () => void {
      const o = isObject(v) ? v : {};
      const { type, component } = o;
      if (!isSlotType(type) || !isComponent(component)) return log('invalid slot registration', 'warn'), NOOP;
      return slots.add({ type, owner: c.id, component: markRaw(component), order: orderOf(o['order']), index });
    },
    // 往别的组件经服务给出的登记表(createTable 建的)里放一项
    add(table: unknown, v: unknown): () => void {
      const o = isObject(v) ? v : {};
      const { component } = o;
      const undo = isComponent(component) ? addTo(table, { owner: c.id, component: markRaw(component), order: orderOf(o['order']), index, area: areaOf(o['area']) }) : null;
      if (!undo) log('invalid registration', 'warn');
      return undo ?? NOOP;
    },
    settings(v: unknown): () => void {
      const o = isObject(v) ? v : {};
      const { id, title, component } = o;
      if (typeof id !== 'string' || !isText(title)) return log('invalid settings registration', 'warn'), NOOP;
      const keys = Array.isArray(o['keys']) ? o['keys'].filter((k): k is string => typeof k === 'string') : null;
      const rows = Array.isArray(o['rows']) ? o['rows'].filter(isRow) : [];
      return settings.add({ id, title, order: orderOf(o['order']), owner: c.id, index, keys, rows, component: isComponent(component) ? markRaw(component) : null });
    },
  };
  const storage = storageOver(op => fox.storageCall(c.id, op));   // 组件自己的数据，和它在别的运行环境里读写的是同一份
  const ctx = root.extend({ id: c.id, config: c.config, storage, log, bus, state: { value: states.of(c.id) }, window: service, i18n: { define } });
  try {
    const fiber = ctx.plugin(await importPlugin(c.url), c.config);
    const stopWaiting = watchWaiting(root, fiber, text => log(text, 'warn'));
    await fiber;
    unloads.set(c.id, () => {
      stopWaiting();
      return fiber.dispose().finally(close);
    });
  } catch (e) {
    close();
    log(`page load failed: ${errorText(e)}`, 'error');
  }
  endLoad(c.id);
}

// 重新加载之前卸载一个组件(停掉插件、取消总线监听)，它的登记保留到加载完成；没加载着时什么都不做
async function unload(id: string): Promise<void> {
  beginLoad(id);
  const stop = unloads.get(id);
  unloads.delete(id);
  await stop?.();
}

// 按主进程的计划加载组件并随计划更新；计划监听在读取首份计划前注册，期间收到的计划不会遗漏
export async function startWindows(): Promise<void> {
  const runner = createPlanRunner({
    load, unload,
    reloadPage: () => location.reload(),
    failed: (id, e) => fox.logWrite(id, `page reload failed: ${errorText(e)}`, 'error'),
  });
  fox.onWindowPlan(runner.next);
  await states.start();
  await runner.start(await fox.windowPlan());
  windows.ready = true;
}
