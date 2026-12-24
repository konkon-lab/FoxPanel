// 面板页面宿主：一块面板一页。向宿主取这一页的计划和外观，建 Cordis 根上下文和宿主服务(i18n、overlay)，
// 加载服务组件的页面部分、根组件(铺满整页)，把各插槽的部件挂进根组件里带 data-slot 的元素(元素出现了才挂)；弹层容器在根组件之上。
// 可滚动区域支持按住拖动滚动(drag-scroll.ts)。计划变了由宿主让整页重载；深色和界面语言变了只换外观，不重载。
// 部件可以报自己想要的大小(ctx.slot.prefer)，根组件看了决定要不要改这一页的宽高(ctx.panel.resize)。

import { Context, type Plugin } from 'cordis';
import { reactive, ref, shallowRef, watchEffect } from 'vue';
import { importPlugin } from '../shared/component-services.ts';
import type { OverlayOptions, OverlayService, PageContext, PanelPageService, PanelPart, PartSize, SlotService } from '../shared/public/page.ts';
import { stateRefs } from '../shared/state-refs.ts';
import type { PageComponent, PanelPagePlan } from '../shared/types.ts';
import { installClick } from './click.ts';
import { installDragScroll } from './drag-scroll.ts';
import { followLook, i18nService, look } from './look.ts';
import { markFailed, mountParts, partClass, type PartMount } from './parts.ts';
import { fox, loadPlugin } from './services.ts';
import { slotService } from './slot.ts';
import './style.css';

const rootEl = document.getElementById('root')!;
const overlayEl = document.getElementById('overlay')!;

// 外观(深色、界面语言)：宿主发送新外观时更新。回调不返回值：返回值需跨越 preload 隔离边界，响应式对象无法传递
fox.onLook(next => { Object.assign(look, next); });
// 显示方给这块面板的消息：原样交给已登记的组件(内容由组件收窄)
const signalListeners = new Set<(data: unknown) => void>();
fox.onSignal(data => {
  for (const fn of signalListeners) fn(data);
});
// 这一页加载的组件的主进程部分发布的状态
const states = stateRefs(fox);

// 弹层：每次打开建一层，盖住整个页面或根组件里指定的区域
const overlayService: OverlayService = {
  open(render, options: OverlayOptions = {}) {
    const layer = document.createElement('div');
    layer.className = 'fox-layer';
    const area = options.cover ? rootEl.querySelector<HTMLElement>(`[data-region="${options.cover}"]`) : null;
    let observer: ResizeObserver | undefined;
    if (area) {
      const place = (): void => {
        const r = area.getBoundingClientRect();
        Object.assign(layer.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      };
      place();
      observer = new ResizeObserver(place);
      observer.observe(area);
    }
    let cleanup: (() => void) | void;
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      observer?.disconnect();
      cleanup?.();
      layer.remove();
    };
    if (options.dismiss !== false) layer.addEventListener('mousedown', e => { if (e.target === layer) close(); });
    overlayEl.append(layer);
    cleanup = render(layer, close);
    return close;
  },
};

// 组件加载失败时在它的元素里放标记
function failed(el: HTMLElement, c: PageComponent): void {
  markFailed(el, () => i18nService.text(c.name), { create: () => document.createElement('div'), follow: fn => { watchEffect(fn); } });
}

// 画数据的服务：把一份数据画进部件的插槽，返回卸载函数
interface Renderer {
  mount(ctx: PageContext, data: unknown): () => void;
}

// 没有页面代码的部件：等清单写的 renderer 这个服务，把数据交给它画
function dataPlugin(id: string, renderer: string, data: unknown): Plugin {
  return {
    name: id,
    inject: [renderer],
    apply(ctx: PageContext) {
      const service = (ctx as unknown as Record<string, Partial<Renderer> | undefined>)[renderer];
      const mount = service?.mount;
      if (typeof mount !== 'function') throw new Error(`service "${renderer}" cannot render data`);
      ctx.effect(() => mount.call(service, ctx, data));
    },
  };
}

async function start(plan: PanelPagePlan): Promise<void> {
  // 这块面板是否正被显示：初值在计划里，之后的变化由通知给出(取得计划后随即登记，变化不会遗漏)
  const visible = ref(plan.visible);
  fox.onVisible(on => { visible.value = on; });
  // 皮肤：在公共样式之后加载
  if (plan.skin) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = plan.skin;
    document.head.append(link);
  }
  // 该页的宽高：根元素随之调整；需修改时请求宿主，宿主返回修改后的宽高
  const size = reactive({ ...plan.size });
  watchEffect(() => {
    rootEl.style.width = `${size.width}px`;
    rootEl.style.height = `${size.height}px`;
  });
  const resize = (width?: number, height?: number): void => {
    void fox.resize(width ?? null, height ?? null).then(next => { Object.assign(size, next); });
  };
  // 显示于普通窗口时页面底部显示棋盘格，用于标示透明区域
  document.documentElement.classList.toggle('fox-preview', plan.preview);
  if (plan.sound) installClick();
  installDragScroll();

  // 以下两张表的键是组件命名的插槽名，使用 Map：constructor 这类名字读不到对象的内置属性
  const parts = new Map<string, PanelPart[]>();   // 各插槽的部件
  // 各插槽当前使用的部件：由该页组件指定(ctx.panel.select)，根组件据此决定显示哪个
  const selected = reactive(new Map<string, string | null>());
  const panelService: PanelPageService = {
    id: plan.id,
    get width() { return size.width; },
    get height() { return size.height; },
    resize,
    get dark() { return look.dark; },
    setDark: on => fox.setDark(on === true),
    get visible() { return visible.value; },
    preview: plan.preview,
    pieced: plan.pieced,
    parts: slot => parts.get(slot) ?? [],
    select: (slot, id) => { selected.set(slot, typeof id === 'string' ? id : null); },
    selected: slot => selected.get(slot) ?? null,
    hide: () => fox.hide(),
    onSignal: fn => {
      signalListeners.add(fn);
      return () => void signalListeners.delete(fn);
    },
  };

  const root = new Context();
  root.provide('i18n', i18nService);
  root.provide('overlay', overlayService);
  // 加载一个组件，slot 是它的 ctx.slot；失败时已写进运行日志
  const load = (c: PageComponent, slot: SlotService): Promise<void> => loadPlugin(
    root, c, () => ('data' in c ? dataPlugin(c.id, c.renderer, c.data) : importPlugin(c.url)),
    { slot, panel: panelService, state: { value: states.of(c.id) } },
  );
  // 加载根组件或一个部件：失败时在它的元素里放标记
  const show = (c: PageComponent, slot: SlotService): void => void load(c, slot).catch(() => failed(slot.el, c));
  // 部件和它们的元素：在根组件加载前创建，根组件初始化时即可获知全部部件
  const mounts: PartMount<HTMLElement>[] = [];
  for (const [slot, list] of Object.entries(plan.parts)) {
    parts.set(slot, list.map(component => {
      const { id, icon } = component;
      const el = document.createElement('div');
      el.className = partClass(slot);
      el.dataset['component'] = id;
      const preferred = shallowRef<PartSize | null>(null);   // 部件报的想要的大小
      const service = slotService(el, preferred);
      mounts.push({ id, slot, el, loaded: false, load: () => show(component, service) });
      return { id, slot, get name() { return i18nService.text(component.name); }, ...(icon ? { icon } : {}), el, get preferred() { return preferred.value; } };
    }));
  }
  // 服务组件的页面部分：不占插槽，元素不在页面里，排在根组件和部件前面加载(别的组件用 inject 等它们)
  for (const c of plan.services) void load(c, slotService(document.createElement('div'))).catch(() => undefined);
  show(plan.root, slotService(rootEl));
  // 部件的元素放进根组件里对应的插槽元素(元素出现了才放)，第一次放进去时加载它；一直没有插槽元素的记进运行日志
  mountParts<HTMLElement>(mounts, {
    find: slot => rootEl.querySelector<HTMLElement>(`[data-slot="${slot}"]`),
    observe: changed => {
      const watcher = new MutationObserver(changed);
      watcher.observe(rootEl, { childList: true, subtree: true });
      return () => watcher.disconnect();
    },
    later: (fn, ms) => void setTimeout(fn, ms),
    warn: (id, text) => fox.logWrite(id, text, 'warn'),
  });
}

followLook(document.documentElement, [rootEl, overlayEl]);

Object.assign(look, await fox.look());
await states.start();
const plan = await fox.plan();
if (plan.kind !== 'panel') throw new Error('这一页不是面板页面');
// 页面的标题是面板的名字(显示在普通窗口里时是窗口标题)
watchEffect(() => { document.title = i18nService.text(plan.root.name); });
await start(plan);
