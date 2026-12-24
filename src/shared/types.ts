// 主进程、preload、页面之间的 IPC 通道名，面板页面、媒体页面、画布页面的接口和要加载的内容，和几处共用的默认值。
// 组件看得到的类型在 public/。

import type { Locale, LogLevel } from './public/base.ts';
import type { MarketSettings } from './public/components.ts';
import type { AppSettings, CodeComponent, PageBase } from './public/fox.ts';
import type { StorageOp } from './public/services.ts';

export const DEFAULT_MARKET: MarketSettings = { registry: 'https://registry.npmmirror.com', scripts: false };

export const DEFAULT_APP: AppSettings = { closeAction: 'ask', admin: false, theme: 'system', zoom: 1, gpu: 'high-performance', autoCheck: true, autoDownload: true, prerelease: true };

// 运行日志在内存中保留的行数(仅保留最近的)：主进程、主窗口、各组件进程向新监听方补发的行数均为此值
export const LOG_KEEP = 2000;

// 面板页面要加载的一个组件：带入口的，或没有页面代码的部件(data 是它的数据，交给 renderer 这个服务来画)
export type PageComponent = CodeComponent | (PageBase & { data: unknown; renderer: string });

// 一块面板的页面需加载的内容，由清单和在用的组件得出。入口地址附带入口文件的修改时间(?t=)，文件变更时整个计划随之更新
export interface PanelPlan {
  kind: 'panel';
  id: string;                        // 面板 id
  root: CodeComponent;               // 根组件：铺满整页
  parts: Record<string, PageComponent[]>;    // 插槽名 → 这个插槽里的部件，按组件顺序
  services: CodeComponent[];         // 根组件和部件要用的服务(沿提供者的 requires 逐层取)里有页面入口的提供者，按组件顺序
  remotes: string[];                 // 本页面可访问的远程服务名
  skin: string | null;              // 皮肤 css 地址
  sound: boolean;                    // 页面出声(按键音)
  focusable: boolean;                // 桌面窗口可以取得键盘焦点；为假的窗口点它不改变桌面的前台，始终在别的窗口上面、不能最小化
  pieced: boolean;                   // 页面切成几块显示(清单声明了 panel.pieces)：服务组件据此决定是否打开遮盖整页的弹层
}

// 面板页面取得的计划：需加载的内容，和这一页在取计划时的状态(由持有页面的 src/main/panels.ts 填写，判断计划是否变化时不比较)
export interface PanelPagePlan extends PanelPlan {
  size: PageSize;                    // 页面宽高(CSS 像素)：清单声明的，或页面自己改成的
  preview: boolean;                  // 页面显示在普通窗口里
  visible: boolean;                  // 这块面板正被显示；之后的变化经 onVisible 送到
}

// 媒体页面要加载的东西：清单写了 media 入口的组件的那份代码
export interface MediaPlan {
  kind: 'media';
  components: CodeComponent[];
  remotes: string[];                 // 本页面可访问的远程服务名
}

// 画布页面要加载的东西：主进程组件自己开的离屏页面，只加载这个组件包里的一个入口。
// 入口地址附带入口文件的修改时间(?t=)，文件变更时整个计划随之更新
export interface CanvasPlan {
  kind: 'canvas';
  id: string;                        // 开它的组件 id
  component: CodeComponent;          // 入口 fox://component/<id>/<入口路径>，带这个组件的设置
  remotes: string[];                 // 本页面可访问的远程服务名
}

// 面板页面、媒体页面、画布页面的外观和界面语言
export interface PageLook {
  dark: boolean;
  locale: Locale;
}

// 核心发到组件总线的通知：一个组件卸载完了(设置、secret、数据已删)，数据是它的 id
export const BUS_COMPONENT_REMOVED = 'core/component-removed';

export const IPC = {
  init: 'app:init',
  language: 'app:language',
  settingsEvent: 'app:settings-event',
  compList: 'components:list',
  compListEvent: 'components:list-event',
  compPick: 'components:pick',
  compInstall: 'components:install',
  compRemove: 'components:remove',
  compSet: 'components:set',
  compSecret: 'components:secret',
  compDevAdd: 'components:dev-add',
  compRemoveUnusable: 'components:remove-unusable',
  compOpenFolder: 'components:open-folder',
  compHostRestart: 'components:host-restart',
  xrRestart: 'xr:restart',
  storageCall: 'storage:call',
  busSend: 'bus:send',
  busEvent: 'bus:event',
  busListen: 'bus:listen',
  updateState: 'update:state',
  updateEvent: 'update:event',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  compSecretReveal: 'components:secret-reveal',
  compNpm: 'components:npm',
  marketSearch: 'market:search',
  marketInfo: 'market:info',
  windowPlan: 'window:plan',
  windowPlanEvent: 'window:plan-event',
  logList: 'log:list',
  logEvent: 'log:event',
  dirList: 'dir:list',
  dirMake: 'dir:make',
  logWrite: 'log:write',
  openExternal: 'app:open-external',
  winMinimize: 'win:minimize',
  winMaximize: 'win:maximize',
  winClose: 'win:close',
  closeAsk: 'win:close-ask',
  closeAnswer: 'win:close-answer',
  closeHandler: 'win:close-handler',
  setApp: 'app:set',
  graphics: 'app:graphics',
  virtualMic: 'app:virtual-mic',
  virtualMicAct: 'app:virtual-mic-act',
  virtualMicEvent: 'app:virtual-mic-event',
  openDataDir: 'app:open-data-dir',
  statsEvent: 'app:stats-event',
  relayUse: 'relay:use',
  relayCall: 'relay:call',
  relayEvent: 'relay:event',
  stateList: 'state:list',
  stateEvent: 'state:event',
} as const;

// 面板页面、媒体页面、画布页面的 preload 用的通道；和 IPC 同名的键是同一个通道
export const PAGE_IPC = {
  plan: 'page:plan',
  look: 'page:look',
  lookEvent: 'page:look-event',
  setDark: 'page:dark',
  visibleEvent: 'page:visible-event',
  signalEvent: 'page:signal-event',
  hide: 'page:hide',
  resize: 'page:resize',
  storageCall: IPC.storageCall,
  busSend: IPC.busSend,
  busListen: IPC.busListen,
  busEvent: IPC.busEvent,
  logWrite: IPC.logWrite,
  relayUse: IPC.relayUse,
  relayCall: IPC.relayCall,
  relayEvent: IPC.relayEvent,
  stateList: IPC.stateList,
  stateEvent: IPC.stateEvent,
} as const;

// 页面的宽高(CSS 像素)
export interface PageSize {
  width: number;
  height: number;
}

// 面板页面、媒体页面、画布页面的 window.fox(dist/preload-page.cjs)
export interface PageApi {
  plan(): Promise<PanelPagePlan | MediaPlan | CanvasPlan>;   // 本页面需加载的内容；面板页面的另带这一页的状态
  look(): Promise<PageLook>;
  onLook(fn: (look: PageLook) => void): void;           // 深色或界面语言变了
  setDark(on: boolean): void;                           // 全部面板一起换深色 / 浅色；只有面板页面能调
  onVisible(fn: (on: boolean) => void): void;           // 这块面板开始或停止被显示(false 时页面不出帧)；取计划时的值在计划的 visible 里
  onSignal(fn: (data: unknown) => void): void;          // 显示方给这块面板的一条消息(内容由显示方和面板约定)；只有面板页面会收到
  hide(): void;                                         // 请显示方收起这块面板；只有面板页面能调，没有显示方时无效
  // 改这一页的宽高(CSS 像素，null = 清单里的值)，返回改成的宽高；只有面板页面能调
  resize(width: number | null, height: number | null): Promise<PageSize>;
  storageCall(id: string, call: StorageOp): Promise<unknown>;   // 组件的数据；id 须为本页面加载的组件
  busSend(channel: string, data: unknown): void;        // 频道要以这一页某个组件的 id 加「/」开头
  busListen(channel: string, on: boolean): void;        // 登记 / 取消登记一个频道(这一页某个组件的频道，或核心的 core/ 频道)；登记了的才送到这一页
  onBus(fn: (channel: string, data: unknown) => void): void;
  logWrite(source: string, text: string, level?: LogLevel): void;   // source 要是这一页加载的组件
  relayUse(name: string, on: boolean): Promise<void>;   // 订阅 / 退订一个远程服务的状态；当前状态和之后的变化都经 onRelay 送来
  // state 是生效的提供方的状态(没有提供方、它还没发布过时 null)，provider 是它的组件 id(没有生效的提供方时 null)
  onRelay(fn: (name: string, state: unknown, provider: string | null) => void): void;
  // 调用远程服务的一个方法。wait 为 true 时等待结果；为 false 时提交至核心后立即返回
  relayCall(name: string, method: string, args: unknown[], wait: boolean): Promise<unknown>;
  // 这一页加载的组件的状态：组件 id → 它的主进程部分最新发布的状态(没发布过的不在里面)；只有面板页面能调
  stateList(): Promise<unknown>;
  onState(fn: (id: string, value: unknown) => void): void;   // 这一页加载的一个组件的状态变了；null = 清空
}
