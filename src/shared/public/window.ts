// 组件看得到的类型：主窗口里组件的 ctx，和页面、插槽、设置页、登记表的登记。

import type { Context } from 'cordis';
import type { Locale, LogLevel, Text } from './base.ts';
import type { SettingDef } from './manifest.ts';
import type { BusService, ReadStateService, StorageService } from './services.ts';

// 一个主窗口页面：侧栏入口 + 铺满内容区的 Vue 组件
export interface WindowPage {
  id: string;                 // 页面 id，别的页面用它跳转
  title: Text;                // 侧栏上的名字
  icon: unknown;              // @lucide/vue 的图标组件
  component: unknown;         // Vue 组件
  order?: number;             // 侧栏位置，小的在上；相同时按组件顺序
}

// 插槽：往宿主的固定位置放一块 Vue 组件
// app：放在整个窗口上的内容(对话框之类)；layout：铺满窗口的外壳(顶栏、侧栏、内容区、状态栏)，有几个时用组件顺序最前的
export interface WindowSlot {
  type: 'app' | 'layout';
  component: unknown;         // Vue 组件
  order?: number;
}

// 设置页的一节：同 id 的合成一节，节里按组件顺序放各组件的自定义内容和配置项
export interface WindowSettings {
  id: string;                 // 节 id
  title: Text;                // 节标题(同 id 取第一个)
  order?: number;             // 节的顺序，小的在上
  keys?: string[];            // 本组件配置里放进这一节的键，不写 = 全部
  rows?: WindowSettingRow[];  // 值不在组件配置里的设置项，排在配置项之后
  component?: unknown;        // 放在配置项前面的 Vue 组件
}

// 值不在组件配置里、由登记它的组件读写的一项设置。名字、说明、类型和选项按 def 显示，与清单里的设置项相同
export interface WindowSettingRow {
  def: SettingDef;
  get(): unknown;                      // 当前的值，取自响应式的数据
  set(value: unknown): Promise<void>;  // 保存界面上改的值；拒绝时，原因显示在说明的位置
}

// 登记表：一个主窗口组件用 @konkon-lab/foxpanel-window 的 createTable 建，经自己提供的服务交出；别的组件用 ctx.window.add 往里放内容
export interface WindowTable {
  readonly entries: readonly WindowTableEntry[];   // 响应式；按 order、再按组件顺序排
}
export interface WindowTableEntry {
  readonly owner: string;       // 登记它的组件 id
  readonly component: unknown;  // Vue 组件
  readonly order: number;       // 没写为 0
  readonly area: string;        // 没写为空
}
export interface WindowEntry {
  component: unknown;         // Vue 组件；同一个组件往同一张表里再次登记它时替换原来的
  order?: number;             // 小的在前；相同时按组件顺序
  area?: string;              // 放在哪里，含义由建表的组件定
}

// 登记都返回撤销函数；组件停用时自动全部去掉，重新加载时到加载完成才整批替换。
// settings 在 ctx.inject 回调里登记时用 sub.effect(() => sub.window.settings(...))，服务失效时随之撤销；
// add 在 ctx.inject 回调里直接调用，提供登记表的组件重新加载时内容不中断
export interface WindowService {
  page(page: WindowPage): () => void;   // 注册页面
  slot(slot: WindowSlot): () => void;   // 注册插槽内容
  settings(s: WindowSettings): () => void;   // 登记到设置页
  add(table: WindowTable, entry: WindowEntry): () => void;   // 往别的组件给出的登记表里放一项
}

// 主窗口文案：加一种语言的一组键；界面用 @konkon-lab/foxpanel-window 的 t 取
export interface WindowI18nService {
  define(locale: Locale, messages: Record<string, string>): void;
}

// 宿主给的各项；组件提供的服务由各约定的文件并入，要在插件的 inject 里声明
export interface WindowServices {
  id: string;                        // 本组件 id
  window: WindowService;
  i18n: WindowI18nService;
  storage: StorageService;
  bus: BusService;
  state: ReadStateService;           // 本组件主进程部分发布的状态
  config: Record<string, unknown>;   // 设置(已补默认值，不含 secret)
  log(text: string, level?: LogLevel): void;   // 写进运行日志；级别默认 info
}

export type WindowContext = Context & WindowServices;
