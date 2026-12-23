// 主进程、preload、页面共用的类型和 IPC 通道名。

import type { StorageOp } from './host-protocol.ts';
import type { ComponentForm, ConfigSection, Manifest, PanelAnchor, PanelPiece, PanelSpawn, SettingDef, Text } from './manifest.ts';
import type { MarketSummary } from './market.ts';

// 界面语言
export const LOCALES = ['zh-Hans', 'zh-Hant', 'ja', 'en', 'ko'] as const;
export type Locale = typeof LOCALES[number];
export type LanguageSetting = 'system' | Locale;

// 组件：顺序(按安装先后，可调整)、已停用的组件、各组件的设置、开发者模式加载的文件夹、
// 自建分组、折叠的分组、改过的显示名、组件市场
export interface ComponentSettings {
  order: string[];
  off: string[];
  config: Record<string, Record<string, unknown>>;
  chosen: Record<string, string>;   // 服务名 → 选用的提供者(组件 id)
  dev: string[];
  devMode: boolean;
  groups: GroupItem[];              // 组件树顶层的各项；哪里都没列的组件排在顶层最后
  folded: string[];               // 默认折叠的分组 key(u:分组 id)
  names: Record<string, string>;    // 组件 id → 显示名
  market: MarketSettings;
}

// 组件市场：下载组件的仓库、是否执行包里的安装脚本
export interface MarketSettings {
  registry: string;
  scripts: boolean;
}

export const DEFAULT_MARKET: MarketSettings = { registry: 'https://registry.npmmirror.com', scripts: false };

// 市场里一个组合包的内容
export interface MarketPack {
  name: Text;
  description?: Text;
  main: string | null;        // 主组件的 id；没有主组件时为 null
  components: MarketSummary[];   // 包里各组件的摘要，顺序同 pack.json
}

// 市场列表里的一个组件包或组合包
export interface MarketItem {
  name: string;               // npm 包名
  version: string;            // 最新版本
  description: string;
  date: string;               // 最新版本的发布时间
  publisher: string;
  downloads: number;          // 最近一个月的下载量
  repository: string;
  component: MarketSummary;   // 组合包时是主组件的摘要，没有主组件时是包里第一个组件的
  pack?: MarketPack;          // 组合包
}

// 一个组件包或组合包的详情
export interface MarketPackage {
  name: string;
  version: string;            // 当前查看的版本
  versions: string[];         // 全部版本，新的在前
  // 这个版本的 foxpanel 字段；没有或不合格时为 null。组合包时是主组件的摘要，没有主组件时是包里第一个组件的
  component: MarketSummary | null;
  pack?: MarketPack;          // 组合包
  license: string;
  readme: string;
  sdk?: string;               // 要的宿主版本范围
  compatible: boolean;        // 能装：摘要合格、宿主版本在范围里
  readyAt?: string;           // 这个版本发布不满一天时：能装的时间(ISO)；没有发布时间时为空字符串
}

// 组件项目中 npm 包的变更：安装(或更换版本)、卸载
export type NpmOp = { op: 'add'; name: string; version: string } | { op: 'remove'; name: string };

// 分组：items 是成员，顺序即组件树里的顺序；成员是组件或分组，分组最多套 GROUP_DEPTH 层(src/shared/groups.ts)
export interface ComponentGroup {
  id: string;
  name: string;
  items: GroupItem[];
}

// 分组树里的一项：组件 id，或一个分组
export type GroupItem = string | ComponentGroup;

// 组件管理里的一行
export interface ComponentRow {
  id: string;
  form: ComponentForm;                      // 形式(界面上作为类别显示)：由清单字段决定，见 shapeOf
  of?: string;                              // 部件挂进的插槽名、数据给的服务名
  label?: Text;                             // 该插槽或该类数据的名称(由开放此扩展点的组件命名)；未命名时缺省
  single?: string;                          // 同类里只用一个的组件(皮肤、单选插槽的部件)：它在选用记录里的键
  name: Text;
  version: string;
  author: string;
  license: string;
  description?: Text;
  icon?: string;                            // fox:// 地址
  folder: string;
  active: boolean;                          // 已启用：处于开启状态且必需的服务齐备；皮肤和单选插槽的部件还须为选用的组件
  on: boolean;                              // 开关
  code: boolean;                            // 带代码：page / window / main 入口，或包里有 Lua 脚本
  dev: boolean;                             // 开发者模式从文件夹加载的
  npm?: string;                             // 从 npm 装的：包名
  pack?: string;                            // 属于组合包：包的标识(PackInfo.name)
  settings: SettingDef[];
  sections: ConfigSection[];                 // 设置的分节
  config: Record<string, unknown>;          // 已补默认值
  secrets: Record<string, boolean>;         // secret 是否已设置
  secretHints: Record<string, string>;      // secret 的预览(前 4 位和后 2 位)；没设时为空
  error?: string;                           // 主进程组件加载出错
  contributes?: Record<string, unknown>;    // 清单里给服务的数据：服务名 → 数据，由提供那个服务的组件校验
  repository?: string;
  bugs?: string;
  provides?: string[];                      // 提供的服务
  // 提供的每个服务：serving = 本组件正在提供它(只用一个的服务是它生效的提供者，全部提供者都用的服务是它在用)；
  // rivals = 在用的别的提供者有几个(有而没有一个 serving 时要用户选用)
  serves?: { name: string; serving: boolean; rivals: number }[];
  requires?: { name: string; id: string | null; on: boolean }[];   // 要用的服务：提供它的组件和它是否在用
  picks?: { name: string; id: string | null; on: boolean }[];      // 选用的组件(清单的 provider 设置项)：服务名、选中的组件(没选时为 null)和它是否在用
  // 正在提供的功能(按运行状态)：panel = 它的面板在面板目录里；part / skin / data = 它是这种形式并且在用
  features?: ComponentForm[];
}

// 清单有误、不能加载的组件文件夹
export interface BrokenComponent {
  folder: string;
  name: string;      // 文件夹名
  errors: string[];
  dev: boolean;
}

// 组件进程：无主进程组件 / 运行中 / 退出后等待重启 / 连续崩溃已停下
export type HostStatus = 'idle' | 'running' | 'restarting' | 'crashed';

// 已安装的一个组合包
export interface PackInfo {
  name: string;             // 包的标识：npm 包名；从文件夹读的包是它 package.json 里的包名，没有时是文件夹名
  title: Text;              // pack.json 的 name
  description?: Text;
  version: string;
  license?: string;
  main: string | null;      // 主组件的 id；没有主组件时为 null
  ids: string[];            // 包里装着的组件的 id，顺序同 pack.json
  lead: string;             // 领头的组件 id：主组件，没有主组件时是 ids 的第一个
}

export interface ComponentList {
  rows: ComponentRow[];
  packs: PackInfo[];
  broken: BrokenComponent[];
  devMode: boolean;
  host: HostStatus;
}

// 选定 zip 后的预览：用户确认后安装
export type ComponentPreview =
  | { ok: true; manifest: Manifest; code: boolean; replaces: string | null }   // replaces = 已装的旧版本
  | { ok: false; cancelled: true }
  | { ok: false; error: string };

export type ComponentResult = { ok: true } | { ok: false; error: string };

// 显示 secret 明文：没通过验证时给原因代码
export type VerifyError = 'noKey' | 'canceled' | 'noDevice' | 'notConfigured' | 'disabled' | 'busy' | 'retries' | 'failed';
export type SecretReveal = { ok: true; value: string } | { ok: false; error: VerifyError };

// 数据文件夹里一个文件夹的子文件夹；rel 是相对数据文件夹的路径(/ 分隔，空 = 数据文件夹本身)
export type DirListing = { ok: true; rel: string; dirs: string[] } | { ok: false; error: string };

// 主窗口对组件的改动
export type ComponentPatch =
  | { kind: 'on'; id: string; on: boolean }
  | { kind: 'use'; id: string }                                   // 单选类别：选用
  | { kind: 'order'; ids: string[] }                              // 同类组件的新顺序
  | { kind: 'configs'; id: string; values: Record<string, unknown> }   // 保存一项或几项设置
  | { kind: 'choose'; service: string; id: string }               // 选用一个服务的提供者；id 为空串 = 不选
  | { kind: 'devMode'; on: boolean }
  | { kind: 'market'; market: MarketSettings }
  | { kind: 'groups'; groups: GroupItem[] }                       // 分组树整个换掉
  | { kind: 'fold'; key: string; folded: boolean }
  | { kind: 'name'; id: string; name: string }                    // 空字符串 = 用清单里的名字
  | { kind: 'none'; key: string };                               // 该类均不启用：key 为皮肤、单选插槽在选用记录中的键

export const CLOSE_ACTIONS = ['ask', 'tray', 'quit'] as const;
export type CloseAction = typeof CLOSE_ACTIONS[number];
export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = typeof THEME_MODES[number];

// 显卡：id 是设备的持久标识，luid 只用于本次 Windows 启动
export interface GraphicsAdapter {
  vendor?: number;   // PCI 厂商编号
  id: string;
  name: string;
  luid: string;
}

// 本次设备枚举：部分设备无法读取时保留其余设备，首选设备无法识别时 preferred 为空
export interface GraphicsCatalog {
  adapters: GraphicsAdapter[];
  preferred: string;
  error: string;
}

// 显卡设置页：可用设备、启动时的选择和实际应用的选择
export interface GraphicsState {
  adapters: Pick<GraphicsAdapter, 'id' | 'name'>[];
  selected: string;
  applied: string;
  preferred: string;
  error: string;
}

// ---------- 虚拟麦克风(由核心管理)：提供给组件的状态、提供给主窗口的状态和操作 ----------

// 一支虚拟麦克风(提供给组件)
export interface VirtualMic {
  index: number;               // 编号(从 0 起)，begin 时以此指定写入的麦克风
  name: string;                // 录音设备显示的名称，其他程序据此选择该麦克风
  ready: boolean;              // 可写入声音：驱动正在运行，声音缓冲已连接
  capturing: boolean | null;   // 是否有程序正在录制该麦克风；驱动不提供此项时为 null
}

// 提供给组件的虚拟麦克风状态
export interface VirtualMicState {
  mics: VirtualMic[];   // 系统中存在设备的各支，按编号排列；均不存在时为空数组。仅 ready 为真的可写入声音
}

// 一支麦克风的设备在系统中的情况：absent 未安装；nodriver 设备存在但驱动未安装；disabled 设备已停用，或其录音端点不在用
// (已停用、已拔出、不存在)；restart 需重启计算机；problem 其他问题；reconnecting 输送声音的通路出错，核心正在重新连接；
// playbackoff 录音端点在用，而写入声音所经的播放端点不在用；running 驱动正在运行。
// nodriver、restart、problem 仅由读取设备节点状态的后端给出，reconnecting、playbackoff 仅由经播放端点写入声音的后端给出
export const VIRTUAL_MIC_DEVICES = ['absent', 'nodriver', 'disabled', 'restart', 'problem', 'reconnecting', 'playbackoff', 'running'] as const;
export type VirtualMicDeviceKind = typeof VIRTUAL_MIC_DEVICES[number];
export type VirtualMicDevice =
  | { kind: Exclude<VirtualMicDeviceKind, 'problem' | 'playbackoff'> }
  | { kind: 'problem'; code: number }            // 设备的问题码
  | { kind: 'playbackoff'; playback: string };   // 该播放端点的名称

// 录音端点在系统声音设置中的情况：在用、已停用、不在系统中、插孔未连接
export const VIRTUAL_MIC_ENDPOINTS = ['active', 'disabled', 'notpresent', 'unplugged'] as const;
export type VirtualMicEndpointState = typeof VIRTUAL_MIC_ENDPOINTS[number];

// 一支麦克风的录音端点
export interface VirtualMicEndpoint {
  state: VirtualMicEndpointState;
  db: number | null;      // 录音音量(dB)；端点不在用时为 null
  mute: boolean | null;   // 静音；端点不在用时为 null
}

// 主窗口显示的一支麦克风
export interface VirtualMicRow {
  index: number;
  name: string;                          // 录音设备显示的名称
  device: VirtualMicDevice;
  ready: boolean;                        // 声音缓冲已连接
  capturing: boolean | null;             // 是否有程序正在录制该麦克风；驱动不提供此项时为 null
  endpoint: VirtualMicEndpoint | null;   // 录音端点；系统中尚不存在时为 null
}

// 程序内安装驱动：install 安装；reinstall 重新安装，仅由提供该操作的后端执行，其余后端以 unsupported 失败
export type VirtualMicSetupAction = 'install' | 'reinstall';

// 安装、卸载驱动失败的步骤：unsupported 后端不提供该操作，未执行；start 后端的 install 抛出；check 前置检查未通过
// (安装时驱动已在系统中，卸载时不在)，未运行安装程序；signature 安装程序的数字签名不符，未运行；elevate 无法启动安装程序；
// setup 安装程序已运行并退出，驱动未安装成功(卸载时为未卸载成功)
export const VIRTUAL_MIC_SETUP_STEPS = ['unsupported', 'start', 'check', 'signature', 'elevate', 'setup'] as const;
export type VirtualMicSetupStep = typeof VIRTUAL_MIC_SETUP_STEPS[number];

// 程序内安装驱动的一次结果：done 安装完成，reboot 为真时重启计算机后才生效；cancelled 未在系统确认窗口中选择「是」；
// failed 发生错误，code 为错误码(无符号 32 位)，无错误码时为 0
export type VirtualMicSetupResult = { action: VirtualMicSetupAction } & (
  | { outcome: 'done'; reboot: boolean }
  | { outcome: 'cancelled' }
  | { outcome: 'failed'; step: VirtualMicSetupStep; code: number }
);

// 程序内安装驱动的情况
export interface VirtualMicSetup {
  running: VirtualMicSetupAction | null;   // 正在执行的操作；不存在时为 null
  last: VirtualMicSetupResult | null;      // 本次运行中上一次的结果；未执行过或正在执行时为 null
}

// 驱动的分发方式：donationware 捐赠软件
export type VirtualMicDriverTerms = 'donationware';

// 提供虚拟麦克风的驱动
export interface VirtualMicDriver {
  name: string;
  vendor: string;                 // 出品方
  site: string;                   // 网站：http 或 https 的地址
  terms: VirtualMicDriverTerms;
  included: boolean;              // 程序附带其安装包
}

// 主窗口显示的虚拟麦克风
export interface VirtualMicView {
  driver: VirtualMicDriver | null;   // 本系统上无驱动可用时为 null
  mics: VirtualMicRow[];             // 编号 0 的一支始终列出，其余仅在系统中存在设备时列出，按编号排列
  setup: VirtualMicSetup;
}

// 主窗口请求的操作：gain = 将该麦克风的录音音量恢复为 0 dB 并取消静音；install、reinstall = 以管理员身份安装、重新安装驱动
export type VirtualMicAct = { action: 'gain'; mic: number } | { action: VirtualMicSetupAction };

// 主窗口：关闭时的操作、管理员权限、主题、缩放、页面渲染的显卡、更新
export interface AppSettings {
  closeAction: CloseAction;
  admin: boolean;          // 启动时请求管理员权限
  theme: ThemeMode;
  zoom: number;            // 主窗口缩放 0.5–1.5
  gpu: string;             // high-performance、system 或显卡的持久标识
  autoCheck: boolean;      // 启动时检查更新
  autoDownload: boolean;   // 发现新版本时在后台下载
  prerelease: boolean;     // 也接收测试版
}

export const DEFAULT_APP: AppSettings = { closeAction: 'ask', admin: false, theme: 'system', zoom: 1, gpu: 'high-performance', autoCheck: true, autoDownload: true, prerelease: true };

// 面板的外观：全部面板共用深色 / 浅色
export interface PanelSettings {
  dark: boolean;
}

export interface Settings {
  language: LanguageSetting;   // 主窗口和面板的界面语言
  components: ComponentSettings;
  app: AppSettings;
  panels: PanelSettings;
}

// 运行日志的一行：source 为空 = 宿主，否则是组件 id
export type LogLevel = 'info' | 'warn' | 'error';
export interface LogEntry {
  id: number;
  time: number;
  level: LogLevel;
  source: string;
  text: string;
}

// 运行日志在内存中保留的行数(仅保留最近的)：主进程、主窗口、各组件进程向新监听方补发的行数均为此值
export const LOG_KEEP = 2000;

// 写一行运行日志：level 默认 info，source 是组件 id(空 = 宿主)
export type Log = (text: string, level?: LogLevel, source?: string) => void;

// 状态栏项的灯：绿 / 黄 / 灰
export const STATUS_LEDS = ['ok', 'wait', 'idle'] as const;

// 状态栏里组件上报的一项：灯、名字、名字后面的数；有 state 或 rows 时悬停弹出卡片
export interface StatusItem {
  led: typeof STATUS_LEDS[number];
  label: Text;
  value?: Text;
  state?: Text;                            // 卡片标题行右边的状态文字
  rows?: { label: Text; value: Text }[];   // 卡片里的行
}

// 状态栏：全部进程的 CPU(%) 和内存(占物理内存 %)、组件上报的项(按组件顺序)、VR 运行时停下了没有(停下了时显示一项，点击重启)
export interface SysStats {
  cpu: number;
  mem: number;
  items: { id: string; item: StatusItem }[];
  vrStopped: boolean;
}

// 页面要加载的组件：各种页面都有的字段
interface PageBase {
  id: string;
  name: Text;
  icon?: string;
  config: Record<string, unknown>;   // 设置(已补默认值)
}

// 页面(面板页面、媒体页面、画布页面、主窗口)要加载的一个带入口的组件：url 是入口 fox://component/<id>/…
export type CodeComponent = PageBase & { url: string };

// 面板页面要加载的一个组件：带入口的，或没有页面代码的部件(data 是它的数据，交给 renderer 这个服务来画)
export type PageComponent = CodeComponent | (PageBase & { data: unknown; renderer: string });

// 面板目录的一项：已启用组件声明的面板(面板 id 即组件 id)
export interface PanelInfo {
  id: string;
  name: Text;
  icon?: string;                     // 图标地址(svg)
  width: number;                     // 清单里的页面宽高(CSS 像素)；页面可自行调整宽高，当前尺寸经页面尺寸通知告知显示方
  height: number;
  scale: number;                     // 纹理倍数：纹理像素 = 页面像素 × scale
  fps: number;                       // 帧率上限
  meters: number;                    // 默认宽度(米)
  minMeters: number;                 // 用户能缩放到的宽度范围(米)
  maxMeters: number;
  anchor: PanelAnchor;               // 第一次出现时附着在哪
  spawn: PanelSpawn;                 // 第一次出现的位置
  glance: boolean;                   // 附着在手上时只在正面朝向眼睛时显示
  keep: boolean;                     // 收起后页面不关
  pieces: PanelPiece[];              // 页面切成的各块(见清单的 panel.pieces)；整页显示的面板为空
}

// 一块面板的页面需加载的内容。入口地址附带入口文件的修改时间(?t=)，文件变更时整个计划随之更新
export interface PanelPlan {
  kind: 'panel';
  id: string;                        // 面板 id
  size: { width: number; height: number };   // 页面宽高(CSS 像素)
  root: CodeComponent;               // 根组件：铺满整页
  parts: Record<string, PageComponent[]>;    // 插槽名 → 这个插槽里的部件，按组件顺序
  services: CodeComponent[];         // 根组件和部件要用的服务(沿提供者的 requires 逐层取)里有页面入口的提供者，按组件顺序
  remotes: string[];                 // 本页面可访问的远程服务名
  skin: string | null;              // 皮肤 css 地址
  sound: boolean;                    // 页面出声(按键音)
  focusable: boolean;                // 桌面窗口可以取得键盘焦点；为假的窗口点它不改变桌面的前台，始终在别的窗口上面、不能最小化
  preview: boolean;                  // 页面显示在普通窗口里
  pieced: boolean;                   // 页面切成几块显示(清单声明了 panel.pieces)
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

// 更新：dev = 开发版不检查，unconfigured = 没配置更新源
// 新版本发布说明里的一条：小标题、列表项、段落，只有文字
export interface UpdateNote {
  kind: 'heading' | 'item' | 'text';
  text: string;
}

export interface UpdateState {
  state: 'idle' | 'dev' | 'unconfigured' | 'checking' | 'latest' | 'available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  percent?: number;
  message?: string;
  notes?: UpdateNote[];   // 新版本的发布说明；有新版本、下载中、下载完成时提供，更新源未提供时缺省
  date?: string;          // 新版本的发布日期(本地的 YYYY-MM-DD)；更新源没给时没有
  url?: string;           // 新版本的发布页(https 地址)；更新源不是 GitHub 时没有
}

export interface InitPayload {
  settings: Settings;
  version: string;
  dataDir: string;
}

// 远程服务的一次调用是谁发的，核心填，不由调用方自报。
// where：process = 主进程组件(component 是它的 id)，panel = 面板页面(component 是面板 id)，
// canvas = 画布页面(component 是开它的组件 id)，media = 媒体页面(一页里的组件分不开，component 为空串)
export interface Caller {
  component: string;
  where: 'process' | 'panel' | 'canvas' | 'media';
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
  compRemoveBroken: 'components:remove-broken',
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

// 面板页面和媒体页面的 preload 用的通道；和 IPC 同名的键是同一个通道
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
  plan(): Promise<PanelPlan | MediaPlan | CanvasPlan>;  // 本页面需加载的内容
  look(): Promise<PageLook>;
  onLook(fn: (look: PageLook) => void): void;           // 深色或界面语言变了
  setDark(on: boolean): void;                           // 全部面板一起换深色 / 浅色；只有面板页面能调
  onVisible(fn: (on: boolean) => void): void;           // 这块面板正被显示(false 时页面不出帧)；登记时按当前的值调一次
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

// 主窗口的 window.fox(dist/preload.cjs)
export interface FoxApi {
  init(): Promise<InitPayload>;
  setLanguage(lang: LanguageSetting): Promise<void>;
  onSettings(fn: (s: Settings) => void): void;          // 设置在其他位置被修改(如面板页面切换深色)
  compList(): Promise<ComponentList>;
  onCompList(fn: (list: ComponentList) => void): void;
  compPick(): Promise<ComponentPreview>;               // 选一个组件 zip，解开检查后等确认
  compInstall(confirm: boolean): Promise<ComponentResult>;   // 安装选好的组件；false = 放弃
  compRemove(id: string): Promise<ComponentResult>;    // 卸载；开发中的组件只移除文件夹登记
  compRemoveBroken(folder: string): Promise<ComponentResult>;
  compSet(patch: ComponentPatch): Promise<ComponentResult>;
  compSecret(id: string, key: string, value: string): Promise<ComponentResult>;   // 空字符串 = 清除
  compDevAdd(): Promise<ComponentResult>;              // 选一个文件夹按开发中的组件加载
  compOpenFolder(folder: string): Promise<void>;
  compHostRestart(): Promise<void>;                   // 重新启动组件进程
  xrRestart(): Promise<void>;                         // 重新启动停下了的 VR 运行时
  storageCall(id: string, call: StorageOp): Promise<unknown>;   // 组件的数据
  busSend(channel: string, data: unknown): void;
  onBus(fn: (channel: string, data: unknown) => void): void;
  stateList(): Promise<unknown>;                      // 各组件的状态：组件 id → 主进程部分最新发布的状态(没发布过的不在里面)
  onState(fn: (id: string, value: unknown) => void): void;   // 一个组件的状态变了；null = 清空
  updateState(): Promise<UpdateState>;
  onUpdate(fn: (s: UpdateState) => void): void;
  updateCheck(): Promise<void>;
  updateInstall(): Promise<void>;                     // 退出并安装下载好的新版本
  windowPlan(): Promise<CodeComponent[]>;             // 主窗口要加载的页面组件
  onWindowPlan(fn: (plan: CodeComponent[]) => void): void;
  logList(): Promise<LogEntry[]>;                     // 内存里的最近日志
  onLog(fn: (lines: LogEntry[]) => void): void;       // 新的几行
  dirList(rel: string): Promise<DirListing>;          // 数据文件夹里某个文件夹的子文件夹(目录设置的选择框用)
  dirMake(rel: string, name: string): Promise<ComponentResult>;   // 在数据文件夹里新建文件夹
  logWrite(source: string, text: string, level?: LogLevel): void;   // 页面组件写日志
  compSecretReveal(id: string, key: string): Promise<SecretReveal>;   // 先过 Windows 安全验证
  compNpm(op: NpmOp): Promise<ComponentResult>;        // 从 npm 装上、换版本或卸载组件
  marketSearch(refresh: boolean): Promise<{ ok: true; items: MarketItem[] } | { ok: false; error: string }>;
  marketInfo(name: string, version?: string): Promise<{ ok: true; pkg: MarketPackage } | { ok: false; error: string }>;
  openExternal(url: string): Promise<void>;           // 用浏览器打开 http / https 地址
  winMinimize(): void;
  winMaximize(): void;                                // 最大化 / 还原
  winClose(): void;                                   // 按「关闭窗口时」的设置处理
  onCloseAsk(fn: () => void): void;                   // 关闭方式为每次询问时点击关闭；仅在有组件处理该事件时询问
  closeAnswer(action: CloseAction | null): void;     // null = 取消
  setApp(patch: Partial<AppSettings>): Promise<void>;
  graphics(): Promise<GraphicsState>;
  virtualMic(): Promise<VirtualMicView>;              // 虚拟麦克风的情况
  virtualMicAct(act: VirtualMicAct): Promise<void>;   // 恢复录音音量、安装驱动(结果经 onVirtualMic 推送)
  onVirtualMic(fn: (view: VirtualMicView) => void): void;   // 虚拟麦克风的情况发生变化
  openDataDir(rel?: string): Promise<void>;           // 打开数据文件夹或其中的路径(/ 分隔)
  onStats(fn: (s: SysStats) => void): void;
}
