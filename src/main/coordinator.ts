// 核心各部分之间的协调：界面语言和外观发给各页面，总线消息发给各页面，媒体页面和面板的计划，四种页面的登记和收尾，
// 组件变化后各部分的更新，组件进程的加载，状态栏数据的汇总。不导入 electron，窗口按用到的成员声明。

import type { AppBridge } from './app.ts';
import type { ComponentHosts } from './components/hosts.ts';
import type { ComponentManager } from './components/manager.ts';
import * as plans from './components/plans.ts';
import type { PageBus } from './page-bus.ts';
import { planIds, type PanelPages, type PanelSpec } from './panels.ts';
import type { ServiceRelay } from './relay.ts';
import { attach, type Attachable, type Senders } from './senders.ts';
import type { Config } from './settings.ts';
import type { StatusItems } from './status.ts';
import type { XrThread } from './xr-thread.ts';
import type { Locale } from '../shared/public/base.ts';
import type { SysStats } from '../shared/public/fox.ts';
import { IPC, PAGE_IPC, type CanvasPlan, type MediaPlan, type PageLook, type PanelPlan } from '../shared/types.ts';
import { matchLocale } from '../shared/util.ts';

export interface CoordinatorDeps {
  config: Pick<Config, 'value'>;
  components: Pick<ComponentManager, 'active' | 'mainComponents'>;
  senders: Pick<Senders, 'addWindow' | 'addMedia' | 'addPanel' | 'addCanvas' | 'remove'>;
  pageBus: Pick<PageBus, 'deliver' | 'drop'>;
  relay: Pick<ServiceRelay, 'sync' | 'forgetPage'>;
  panels: Pick<PanelPages, 'sync' | 'sendAll'>;
  hosts: Pick<ComponentHosts, 'load'>;
  xr: Pick<XrThread, 'fragments' | 'halted'>;
  appBridge: Pick<AppBridge, 'refresh'>;
  status: Pick<StatusItems, 'items'>;
  // 主窗口；窗口不在时 webContents 为 null、send 不发送
  window: { readonly webContents: { readonly id: number } | null; send(channel: string, ...args: unknown[]): void };
  // 媒体页面；没有组件需要它时 webContents 为 null
  media: { readonly webContents: { readonly id: number; send(channel: string, ...args: unknown[]): void } | null; sync(plan: MediaPlan): void };
  usage(): Pick<SysStats, 'cpu' | 'mem'>;
  systemLocale(): string;   // 系统的界面语言
  stopped(): boolean;       // 已进入退出流程
}

export class Coordinator {
  private readonly deps: CoordinatorDeps;
  private lookSig: string;        // 各页面当前持有的外观(JSON)
  private hostLoadTurn = 0;       // loadHost 的调用次数：等待解密期间出现新调用时，旧调用作废

  constructor(deps: CoordinatorDeps) {
    this.deps = deps;
    this.lookSig = JSON.stringify(this.look());
  }

  // 界面语言：跟随系统时按系统语言选择
  locale(): Locale {
    const { language } = this.deps.config.value;
    return language === 'system' ? matchLocale(this.deps.systemLocale()) : language;
  }

  // 面板页面、画布页面和媒体页面的外观和界面语言
  look(): PageLook {
    return { dark: this.deps.config.value.panels.dark, locale: this.locale() };
  }

  // 外观(深色、界面语言)与页面当前持有的不一致时发送给全部面板页面、画布页面和媒体页面
  pushLook(): void {
    const look = this.look();
    const sig = JSON.stringify(look);
    if (sig === this.lookSig) return;
    this.lookSig = sig;
    this.deps.panels.sendAll(PAGE_IPC.lookEvent, look);
    this.deps.media.webContents?.send(PAGE_IPC.lookEvent, look);
  }

  // 总线消息发给页面：面板页面、画布页面和媒体页面里登记了这个频道的，以及主窗口(接收全部)；from = 发出它的页面(webContents 的 id)，不回发给发送方
  busToPages(channel: string, data: unknown, from?: number): void {
    this.deps.pageBus.deliver(channel, data, from);
    if (this.deps.window.webContents?.id !== from) this.deps.window.send(IPC.busEvent, channel, data);
  }

  // 媒体页面的计划：清单写了 media 入口的组件及其可访问的远程服务
  mediaPlan(): MediaPlan {
    return plans.mediaPlan(this.deps.components.active);
  }

  // 面板目录和各块面板页面需加载的内容
  panelSpecs(): PanelSpec[] {
    const { active } = this.deps.components;
    const byId = new Map(plans.panelPlans(active).map(p => [p.id, p]));
    return plans.panelInfos(active).flatMap(info => {
      const plan = byId.get(info.id);
      return plan ? [{ info, plan }] : [];
    });
  }

  // 登记一个页面，或它的计划变了：主窗口、媒体页面、面板页面、画布页面各附带其加载的组件 id 和可访问的远程服务
  adopt(page: number, what: { kind: 'window' } | MediaPlan | PanelPlan | CanvasPlan): void {
    const { senders } = this.deps;
    switch (what.kind) {
      case 'window': return senders.addWindow(page);
      case 'media': return senders.addMedia(page, what.components.map(c => c.id), what.remotes);
      case 'panel': return senders.addPanel(page, what.id, planIds(what), what.remotes);
      case 'canvas': return senders.addCanvas(page, what.id, what.remotes);
      default: what satisfies never;
    }
  }

  // 页面开始重新加载：清除其登记的总线频道和远程服务的订阅，页面加载后重新登记
  restarted(page: number): void {
    this.deps.pageBus.drop(page);
    this.deps.relay.forgetPage(page);
  }

  // 页面的窗口已销毁：注销，清除其登记的总线频道和远程服务的订阅
  dropped(page: number): void {
    this.deps.senders.remove(page);
    this.deps.pageBus.drop(page);
    this.deps.relay.forgetPage(page);
  }

  // 主窗口或媒体页面的窗口建好(加载地址之前)：登记，加上页面限制，此后的重新加载和销毁由窗口的事件触发。
  // 面板页面和画布页面的登记、重新加载和销毁由 panels.ts 触发
  opened(wc: Attachable, kind: 'window' | 'media'): void {
    this.adopt(wc.id, kind === 'media' ? this.mediaPlan() : { kind });
    attach(wc, this);
  }

  // 组件变了：媒体页面、面板页面、画布页面(均仅重载计划有变化的页面)、远程服务的提供方、VR 运行时的动作声明、
  // 应用信息、组件进程按新组件更新
  componentsChanged(): void {
    this.loadMedia();
    this.deps.panels.sync(this.panelSpecs());
    this.deps.relay.sync();
    this.deps.xr.fragments(plans.xrFragments(this.deps.components.active));
    this.deps.appBridge.refresh();
    void this.loadHost();
  }

  // 媒体页面按当前的组件加载：已打开的页面以新计划登记，计划有变化时随即重载；进入退出流程后不打开窗口
  loadMedia(): void {
    if (this.deps.stopped()) return;
    const { media } = this.deps;
    const plan = this.mediaPlan();
    if (media.webContents) this.adopt(media.webContents.id, plan);
    media.sync(plan);
  }

  // 组件进程按当前的组件加载。解密 secret 需要等待：等待期间再次调用时，仅最后一次生效
  async loadHost(): Promise<void> {
    const turn = ++this.hostLoadTurn;
    const list = await this.deps.components.mainComponents();
    if (turn !== this.hostLoadTurn || this.deps.stopped()) return;
    this.deps.hosts.load(list);
  }

  // 状态栏：CPU、内存；组件上报的项按组件顺序；VR 运行时停下了没有
  sendStats(): void {
    const { items: reported } = this.deps.status;
    const items = this.deps.components.active.list.flatMap(c => {
      const item = reported.get(c.manifest.id);
      return item ? [{ id: c.manifest.id, item }] : [];
    });
    const stats: SysStats = { ...this.deps.usage(), items, vrStopped: this.deps.xr.halted };
    this.deps.window.send(IPC.statsEvent, stats);
  }
}
