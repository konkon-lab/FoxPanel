// 开发用的显示方：把每块显示着的面板显示成一个普通窗口(不用 SteamVR)，提供远程服务 panels。
// 布局用各显示方共用的状态机(打开和收起、总开关、常显、锁、宽度、同时显示的上限)，放在内存里不存盘；
// 同时显示的上限和两个快捷位来自组件的设置。宽度、锁、位置、附着在哪、抬手才显示对窗口无实际效果，但仍记录在布局中并出现在状态里。
// 收起的面板隐藏窗口；清单没写 keep 的，隐藏达到 PAGE_LINGER_MS 后关闭页面。
// 远程服务 panels 的登记未生效时(其他显示方生效)不打开任何窗口，状态中视为未连接；生效时按布局打开，转为待命时全部关闭。
// 只在带环境变量 FOXPANEL_PANELS=1 启动时由宿主加载，不出现在组件列表里。

import type { DisplayOptions, MainContext, PanelFeed, Text } from '@konkon-lab/foxpanel-sdk';
import { applyCommand, serveCalls, type PanelsCommand } from '../../../components/_shared/panels/calls.ts';
import {
  dropPanel, emptyLayout, failPanel, PAGE_LINGER_MS, plainPanels, retryAll, setOpen, sharedSettings, shownSet, viewOf, withCatalog,
  type DisplaySettings, type Layout,
} from '../../../components/_shared/panels/layout.ts';

// 显示方的名字(远程服务 panels 的状态里的 display)
const NAME: Text = { 'zh-Hans': '桌面显示', 'zh-Hant': '桌面顯示', ja: 'デスクトップ表示', en: 'Desktop display', ko: '데스크톱 표시' };
// 显示方的选项：窗口没有手柄交互，清单里没有这些设置，固定的值只发布在状态里
const OPTIONS: DisplayOptions = { blockInput: true, grabDelay: 0.15, stretch: true, snap: true, recenter: 'away' };
const REMOVED = 'core/component-removed';   // 核心 → 各组件：一个组件卸载完了，数据是它的 id

// 一块开着页面的面板
interface Shown {
  feed: PanelFeed;                       // 页面的把手
  painting: boolean;                     // 窗口显示着
  timer: NodeJS.Timeout | undefined;     // 窗口已隐藏，等待关闭页面
}

// 这里用到的宿主服务
export interface DisplayContext {
  panels: MainContext['panels'];
  relay: MainContext['relay'];
  log: MainContext['log'];
  config: MainContext['config'];
  bus: Pick<MainContext['bus'], 'on'>;
  effect(fn: () => () => void): unknown;   // 登记组件停用时的清理
}

export function mount(ctx: DisplayContext): void {
  const settings: DisplaySettings = { options: OPTIONS, ...sharedSettings(ctx.config) };
  let layout = withCatalog(emptyLayout(false), plainPanels(ctx.panels.list));
  const pages = new Map<string, Shown>();       // 面板 id → 它开着的页面

  // 关闭一块面板的页面
  const close = (id: string, page: Shown): void => {
    clearTimeout(page.timer);
    pages.delete(id);
    page.feed.close();
  };

  // 按布局核对后发布状态：该显示的面板开页面或显示窗口；不该显示的隐藏窗口，清单没写 keep 的隐藏满 PAGE_LINGER_MS 关掉页面；
  // 不在目录中的面板关闭页面。登记未生效时关闭全部页面，不打开任何面板
  const sync = (): void => {
    const list = plainPanels(ctx.panels.list);
    const active = serving.active;
    const shown = new Set(active ? shownSet(layout, settings) : []);
    for (const [id, page] of [...pages]) {
      const info = list.find(p => p.id === id);
      if (!info || !active) {
        close(id, page);
      } else if (shown.has(id)) {
        clearTimeout(page.timer);
        page.timer = undefined;
        if (!page.painting) page.feed.setPainting(true);
        page.painting = true;
      } else {
        if (page.painting) page.feed.setPainting(false);
        page.painting = false;
        if (!info.keep) page.timer ??= setTimeout(() => close(id, page), PAGE_LINGER_MS);
      }
    }
    for (const id of shown) if (!pages.has(id)) open(id);
    serving.publish(viewOf(layout, list, settings, { display: NAME, connected: active, hidden: [], controller: null, pad: null, headset: '' }));
  };

  // 应用新布局；与当前布局相同时不处理
  const change = (next: Layout): void => {
    if (next === layout) return;
    layout = next;
    sync();
  };

  // 打开一块面板的窗口。页面出错：关闭页面，该面板出错停用(视为已关闭并附原因，再次打开时重试)；窗口不存在(被用户关闭、面板已不在目录中)：视为已关闭
  const open = (id: string): void => {
    const feed = ctx.panels.open(id, 'window');
    const page: Shown = { feed, painting: true, timer: undefined };
    pages.set(id, page);
    feed.onState((state, detail) => {
      if (pages.get(id) !== page) return;
      if (state !== 'failed' && state !== 'gone') return;
      clearTimeout(page.timer);
      pages.delete(id);
      if (state === 'failed') {
        const reason = detail ?? 'panel page failed';
        ctx.log(`panel ${id} closed: ${reason}`, 'warn');
        feed.close();
        layout = failPanel(layout, id, reason);
      } else layout = setOpen(layout, settings, id, false);
      sync();
    });
  };

  // 远程服务 panels 的一次调用：布局命令作用到布局上；打开绑定界面不支持，记一行日志
  const run = (command: PanelsCommand): void => {
    if (command.kind === 'bindings') ctx.log('bindings ignored: the desktop display has no binding page');
    else change(applyCommand(layout, plainPanels(ctx.panels.list), settings, command));
  };

  const serving = ctx.relay.serve('panels', serveCalls(run));
  // 登记生效：重试出错停用的面板，按布局打开窗口；转为待命：关闭全部窗口
  serving.watch(active => {
    if (active) layout = retryAll(layout);
    sync();
  });
  ctx.panels.watch(() => {
    layout = withCatalog(layout, plainPanels(ctx.panels.list));
    sync();
  });
  ctx.bus.on(REMOVED, id => { if (typeof id === 'string') change(dropPanel(layout, id)); });
  ctx.effect(() => () => {
    for (const page of pages.values()) clearTimeout(page.timer);
  });
  sync();
}

export default {
  name: 'yanuo.display-desktop',
  apply: (ctx: MainContext): void => mount(ctx),
};
