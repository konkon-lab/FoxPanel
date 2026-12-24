// 远程服务 panels 的实现和布局的持有者：调用收窄成命令后作用到布局上(共用的状态机)，发布 PanelsState，把布局存进组件数据。
// 布局的改动暂存：已连接 SteamVR 时在每帧循环末尾统一发布一次(同一帧内的改动合并)，未连接时立即发布。
// 远程服务登记是否生效(在同名提供者中排序靠后时处于待命)由此处读取。

import type { ControllerKind, LogLevel, PanelInfo, PanelsCalls, PanelsState, Served, Serving, StorageService, Text } from '@konkon-lab/foxpanel-sdk';
import { applyCommand, serveCalls, type PanelsCommand } from '../../_shared/panels/calls.ts';
import {
  dropPanel, failPanel, quickKey, retryAll, shownSet, storedOf, stowAll, viewOf, withCatalog, type DisplaySettings, type Layout, type StoredLayout,
} from '../../_shared/panels/layout.ts';
import { errorText } from '../../_shared/util.ts';

export const LAYOUT_KEY = 'layout';   // 布局在组件数据里的键
const SAVE_DELAY_MS = 500;            // 布局变了以后隔这么久(毫秒)存盘；这期间又变了就重新等

// 作用到布局上的命令：远程服务 panels 的调用，加手柄上的快捷位键
export type BoardCommand = PanelsCommand | { kind: 'quick'; slot: 1 | 2 };

// 布局、显示方的设置、面板目录：每帧循环读它们，经这里改布局
export interface Board {
  readonly layout: Layout;
  readonly settings: DisplaySettings;
  readonly list: readonly PanelInfo[];
  // 修改布局：fn 返回新布局，返回原对象表示未改变
  change(fn: (layout: Layout) => Layout): void;
  run(command: BoardCommand): void;
  // 一块面板出错停用：视为关闭，状态中附带原因，不写入存储；重新打开、总开关显示面板(或无面板可显示、可收起时按总开关)、
  // 重新连接时清除原因并重试
  fail(id: string, reason: string): void;
  // 应当显示但当前未显示的面板(附着的设备不在、抬手才显示的没朝向眼睛、等待头显姿态有效后摆放)：状态里它们的 visible 为假
  conceal(ids: readonly string[]): void;
  // 有改动时发布一次状态
  flush(): void;
}

export interface ControlDeps {
  headset?(): string;                                // 已连接头显的型号，空 = 未知
  serve(calls: Served<PanelsCalls>): Serving<PanelsState>;   // 登记成远程服务 panels 的提供方
  storage: Pick<StorageService, 'set'>;
  log(text: string, level?: LogLevel): void;
  display: Text;                                     // 显示方的名字
  settings: DisplaySettings;
  list(): readonly PanelInfo[];                      // 面板目录
  connected(): boolean;                              // 是否已连接 SteamVR
  controller(): ControllerKind | null;               // 已连接手柄的种类
  pad(): string | null;                              // 正处于手柄输入的手柄输入面板的 id；未进入手柄输入时为 null
  bindings(): void;                                  // 打开 SteamVR 的手柄按键绑定界面
  report(connected: boolean, shown: number): void;   // 连接状态和显示着的面板数变了(状态栏)
}

export class Control implements Board {
  layout: Layout;
  readonly settings: DisplaySettings;
  private readonly deps: ControlDeps;
  private readonly serving: Serving<PanelsState>;
  private dirty = true;                                  // 有还没发布的改动
  private hidden: readonly string[] = [];                // 该显示而这一刻没在显示的面板
  private controller: ControllerKind | null = null;      // 最近一次发布的手柄种类
  private pad: string | null = null;                     // 最近一次发布的处于手柄输入的面板
  private stored: StoredLayout;                        // 最近一次保存(或读取)的布局
  private timer: NodeJS.Timeout | undefined;             // 延迟保存的计时器

  // layout：从存储读取的布局(尚未合并面板目录)，或同一进程中上次保留的布局
  constructor(deps: ControlDeps, layout: Layout) {
    this.deps = deps;
    this.settings = deps.settings;
    this.layout = withCatalog(layout, deps.list());
    this.stored = storedOf(this.layout);
    this.serving = deps.serve(serveCalls(command => this.run(command)));
  }

  get list(): readonly PanelInfo[] {
    return this.deps.list();
  }

  // 远程服务 panels 的登记处于生效状态：本显示方应连接 SteamVR 并显示面板
  get active(): boolean {
    return this.serving.active;
  }

  // 登记的生效状态变化时回调；返回取消函数
  watch(fn: (active: boolean) => void): () => void {
    return this.serving.watch(fn);
  }

  change(fn: (layout: Layout) => Layout): void {
    const next = fn(this.layout);
    if (next === this.layout) return;
    this.layout = next;
    this.dirty = true;
  }

  // 命令作用到布局上
  run(command: BoardCommand): void {
    if (command.kind === 'bindings') return this.deps.bindings();
    const { settings } = this;
    this.change(layout => (command.kind === 'quick' ? quickKey(layout, settings, command.slot) : applyCommand(layout, this.list, settings, command)));
    this.settle();
  }

  fail(id: string, reason: string): void {
    this.change(layout => failPanel(layout, id, reason));
  }

  conceal(ids: readonly string[]): void {
    if (ids.length === this.hidden.length && ids.every((id, i) => id === this.hidden[i])) return;
    this.hidden = [...ids];
    this.dirty = true;
  }

  // 面板目录变了；面板的名字、图标、宽度范围变了也要发布
  catalog(list: readonly PanelInfo[]): void {
    this.dirty = true;
    this.change(layout => withCatalog(layout, list));
    this.settle();
  }

  // 组件卸载完成：删除其面板的记录
  removed(id: string): void {
    this.change(layout => dropPanel(layout, id));
    this.settle();
  }

  // 连接状态变化：断开时收起正在显示的面板(重新连接后悬浮窗口保持隐藏，按总开关键恢复)；连接后重试因出错停用的面板
  link(): void {
    this.change(this.deps.connected() ? retryAll : stowAll);
    this.dirty = true;
    this.flush();
  }

  // 未连接时不运行每帧循环：立即发布
  private settle(): void {
    if (!this.deps.connected()) this.flush();
  }

  // 布局有改动、已连接手柄的种类变化、进入或退出手柄输入时发布
  flush(): void {
    const controller = this.deps.controller();
    const pad = this.deps.pad();
    if (!this.dirty && controller === this.controller && pad === this.pad) return;
    this.dirty = false;
    this.controller = controller;
    this.pad = pad;
    const connected = this.deps.connected();
    const { hidden } = this;
    const state = viewOf(this.layout, this.list, this.settings, { display: this.deps.display, connected, hidden, controller, pad });
    const headset = connected && this.deps.headset?.();
    this.serving.publish(headset ? { ...state, headset } : state);
    this.deps.report(connected, connected ? shownSet(this.layout, this.settings).filter(id => !hidden.includes(id)).length : 0);
    if (this.layout.locked === this.stored.locked && this.layout.panels === this.stored.panels) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), SAVE_DELAY_MS);
  }

  // 布局存进组件数据
  private save(): void {
    this.timer = undefined;
    this.stored = storedOf(this.layout);
    this.deps.storage.set(LAYOUT_KEY, this.stored).catch((e: unknown) => this.deps.log(`cannot save layout: ${errorText(e)}`, 'warn'));
  }

  // 组件停用：立即保存尚未保存的改动
  dispose(): void {
    clearTimeout(this.timer);
    if (this.layout.locked !== this.stored.locked || this.layout.panels !== this.stored.panels) this.save();
  }
}
