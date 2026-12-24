// 组件看得到的类型：主进程组件的 ctx，和其中用到的应用信息、诊断摘要、面板目录、页面的帧和指点事件、虚拟麦克风的状态。

import type { Context } from 'cordis';
import type { Locale, LogEntry, LogLevel, StatusItem, Text } from './base.ts';
import type { Manifest, PanelAnchor, PanelPiece, PanelScale, PanelSpawn } from './manifest.ts';
import type { BusService, RelayService, StorageService } from './services.ts';
import type { XrService } from './xr.ts';

// 宿主推给全部组件进程的应用信息
export interface AppInfo {
  runtime: { startupMs: number; gpuVendor: number | null };                              // 启动耗时(毫秒)、首选显卡的厂商编号(无法读取时为 null)
  version: string;                                                                       // 程序版本
  packaged: boolean;                                                                     // 是安装包里的程序，不是从源码启动的
  locale: Locale;                                                                        // 界面语言
  // 装着的全部组件，按组件顺序；on = 开关开着，active = 正在用(开着、必需的服务都有，皮肤和单选插槽的部件还须为被选用者)，
  // serves = 清单 provides 里它正在提供着的那些服务名：只用一个的，它是生效的提供者；全部提供者都用的(清单 requires 里写 { "every": true } 的服务)，它在用
  components: { id: string; name: Text; dir: string; manifest: Manifest; on: boolean; active: boolean; serves: string[] }[];
}

// 应用信息和对应用的操作
export interface AppService {
  readonly info: AppInfo;                       // 最新的一份
  watch(fn: (info: AppInfo) => void): () => void;   // 变了回调(登记时不调)；返回取消函数，组件卸载时自动取消
  // 开关一个装着的组件：仅操作该组件，不一并启用其必需的服务和选用的组件。只能开关提供了本组件清单 requires 里写的服务的组件，其他组件不在此接口的控制范围内
  setOn(id: string, on: boolean): void;
  clipboard: { read(): Promise<string>; write(text: string): void };   // 系统剪贴板的文字；读不了时为空串
}

// ---------- 虚拟麦克风 ----------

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

// 虚拟麦克风(核心提供)：将声音写入系统中的虚拟麦克风，VRChat、Discord 等程序选择它作为麦克风即可录到。
// 声音按片段发送：begin 开始一段，audio 逐块发送采样，end 表示发送完毕，cancel 表示取消。clip 是组件自行指定的编号(安全正整数)。
// 同一组件的各段按 begin 的先后依次播放，不同组件的声音混合在一起。采样为 48 kHz 单声道 16 位 PCM(小端)。
// - 仅 state.mics 中 ready 为真的麦克风可写入声音。begin 返回 true 表示核心已接受该段，不表示有程序录到了它。
// - 麦克风的 capturing 为布尔值时：无程序录制该麦克风时，送来的声音被丢弃，不保留到以后。capturing 为 null 时驱动不提供此项，
//   声音始终写入麦克风。
// - 从静音开始播放时核心约 70 毫秒后将声音写入麦克风：预留的余量使边生成边发送、按实时速度到达的采样也能连续；核心最多领先麦克风 250 毫秒写入，
//   发送更快的采样排队等待。cancel 后核心约 30 毫秒内淡出(淡出 5 毫秒)。驱动自身的缓冲另计，录到的时刻比上述时间更晚。
// - 一段尚未发送完毕、排队的采样已播放完：末尾淡出，后续采样到达时淡入并继续播放；此种停顿超过 30 秒时，该段按发送完毕处理。
// - 一个组件最多同时排队 256 段、2 分钟的采样，超出的 begin 返回 false、超出的采样块被丢弃并记录一行日志(来源为本组件)。
// - 组件卸载、重新加载或进程退出时，其排队中的声音全部丢弃，正在播放的淡出；重新加载的实例与此前实例的编号互不冲突。
export interface VirtualMicService {
  readonly state: Readonly<VirtualMicState> | null;   // 核心告知之前为 null
  watch(fn: (state: Readonly<VirtualMicState>) => void): () => void;   // 状态变化时回调(登记时不调用)；返回取消函数，组件卸载时自动取消
  // 开始一段，写入编号为 mic 的麦克风：已接受为 true；编号已占用(已取消但仍在淡出的也计入)、该麦克风不可用、队列已满时为 false
  begin(clip: number, mic: number): Promise<boolean>;
  audio(clip: number, pcm: Uint8Array): void;           // 该段的下一块采样：字节数为偶数，一块不超过 48000 字节(0.5 秒)
  end(clip: number): void;                              // 该段发送完毕，播放至结束
  cancel(clip: number): void;                           // 取消该段：尚未播放的丢弃，正在播放的淡出；此后送来的采样丢弃，不记录日志
}

// ---------- 状态栏、组件的状态、日志、诊断 ----------

// 状态栏里本组件的一项：null = 去掉；组件停用时自动去掉
export interface StatusService {
  set(item: StatusItem | null): void;
}

// 本组件的状态：发布整份(能存成 JSON 的值，不超过 256 KB，超过的丢弃并记一行警告)，宿主记着最新的一份，
// 交给本组件在主窗口和面板页面里的部分(ctx.state.value)，不给别的组件。和总线消息按发出的先后送达，宿主不合并、不节流。
// 组件卸载完、进程退出时宿主清空(读的一方得到 null)
export interface StateService {
  set(value: unknown): void;
}

// 运行日志：接收每一行(首先推送内存中已有的行)，返回取消函数
export interface LogsService {
  on(fn: (line: LogEntry) => void): () => void;
}

// 宿主诊断摘要。栈帧只保留入口文件和行列号。
export interface Diagnostic {
  id: string;
  run: string;
  time: number;
  version: string;
  process: 'main' | 'renderer' | 'component' | 'gpu';
  type: 'error' | 'load-failed' | 'crash' | 'interrupted' | 'app_exit';
  reason: string;
  component?: string;
  componentVersion?: string;
  exitCode?: number;
  frames?: string[];
}

// 每个组件一个订阅，确认后交付下一条。进程重启时续读未确认的记录。
export interface DiagnosticsService {
  readonly run: string;
  on(fn: (event: Diagnostic, ack: () => void) => void): () => void;
  reset(): void;   // 停止订阅并丢弃本组件的进度
}

// ---------- 面板页面和画布页面 ----------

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

// 面板页面怎么显示：frames = 离屏渲染、每一帧交给收帧的组件，window = 普通窗口
export const PANEL_MODES = ['frames', 'window'] as const;
export type PanelMode = typeof PANEL_MODES[number];

// 发给面板页面的指点事件。坐标是纹理像素(窗口方式下是页面像素)，宿主换成页面像素；
// move 的 held = 左键按着；wheel 的 dx、dy 是内容滚动的像素，dy 为正往下滚、dx 为正往右滚；leave = 指针移出了面板
// signal = 显示方给这块面板的页面的一条消息：内容由显示方和面板约定，核心不看，只限大小(存成 JSON 不超过 4096 字节)；页面自己收窄
export type PanelInput =
  | { kind: 'move'; x: number; y: number; held: boolean }
  | { kind: 'down' | 'up'; x: number; y: number }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'leave' }
  | { kind: 'signal'; data: unknown };

// 面板页面、画布页面的状态：在加载、加载好了、出错了(加载失败、渲染进程退出、开不了)、
// 页面已失效(面板不在目录中、打开画布页面的组件已停用、窗口已关闭或已转交其他进程)
export type PanelPageState = 'loading' | 'ready' | 'failed' | 'gone';

// 面板页面的一帧：GPU 共享纹理的 NT 句柄(已复制进本进程)
export interface PanelFrame {
  seq: number;
  handle: bigint;                               // 用完调 release(seq) 并自己关掉句柄
  width: number;                                // 这一帧纹理的像素
  height: number;
}

// 组件开着的一页(显示方开的面板页面，或组件自己的画布页面)
export interface PanelFeed {
  readonly id: string;                          // 面板 id；画布页面的是「组件 id/入口路径」
  readonly width: number;                       // 纹理像素(窗口方式下是页面像素)；宿主通知之前为 0
  readonly height: number;
  readonly state: PanelPageState;
  onFrame(fn: (f: PanelFrame) => void): void;   // 接收帧；未登记回调时，宿主发来的帧由组件进程关闭句柄并归还
  onDrop(fn: (seq: number) => void): void;      // 宿主已丢弃该帧(积压的帧过多)：不可再使用，应关闭句柄，无需 release
  onSize(fn: (width: number, height: number) => void): void;
  onState(fn: (state: PanelPageState, detail?: string) => void): void;
  release(seq: number): void;                   // 这一帧用完了
  input(e: PanelInput): void;                   // 指点事件
  setPainting(on: boolean): void;               // 停画 / 恢复(恢复时宿主让页面重画一帧)；窗口方式下是隐藏 / 显示窗口
  setFrameRate(fps: number): void;              // 不超过这一页的帧率上限(面板清单里的，或开画布页面时给的)
  close(): void;                                // 关掉页面
}

// 画布页面的宽高(CSS 像素，64–4096 的整数)、纹理倍数、帧率上限(1–60 的整数)；纹理像素(宽 × 高 × scale²)不超过 4 194 304
export interface CanvasOptions {
  width: number;
  height: number;
  scale: PanelScale;
  fps: number;
}

// 组件自己开着的一张画布页面：成员同 PanelFeed，另能改页面的宽高、请求重画一帧
export interface CanvasFeed extends PanelFeed {
  // 改页面的宽高(CSS 像素，要求同 CanvasOptions)：宽高和现在的不一样时纹理像素跟着变，onSize 得到新的；
  // 和现在的一样时什么都不做，onSize 不触发；不合格的不改，运行日志里有一行警告
  resize(width: number, height: number): void;
  // 让页面重画一帧，返回这次请求的编号(大于 0，逐次递增)；停画时在恢复之后画。这一页是本组件悬浮层的来源时，
  // 该层 XrLayerState.repaint 不小于这个编号，即表示纹理里已是核心收到请求之后页面交出的画面。请求之前画出、之后才交出的一帧
  // 同样带有这个编号，因此在页面回执内容已画好之后调用
  repaint(): number;
}

// 画布页面(ctx.canvas)：主进程组件开一张自己的离屏页面，页面里跑本组件包里 entry 这个入口(包内的相对路径，各段用「/」分开、
// 不写「.」段；ES 模块，默认导出 Cordis 插件，apply 拿到 CanvasContext)，画出的帧只交给本组件。入口不写在清单里。
// 同一个入口只有一页，再次打开时复用原页面(宽高、帧率照这一次给的；纹理倍数不同时页面重建)；一个组件最多同时有 2 页。
// options 不合格、包里没有这个入口、页面数到了上限时页面状态是 failed(detail 是原因)。
// 页面的设置变了时页面重新加载；组件停用时自动放开，页面由宿主留一段时间
export interface CanvasHostService {
  open(entry: string, options: CanvasOptions): CanvasFeed;
}

// 面板目录和面板页面(ctx.panels)
export interface PanelsHostService {
  readonly list: readonly PanelInfo[];          // 面板目录：开着的组件声明的面板，按组件顺序
  watch(fn: (list: readonly PanelInfo[]) => void): () => void;   // 目录变了回调(登记时不调)；返回取消函数，组件卸载时自动取消
  // 开一块面板的页面：只有当前生效的显示方(清单 provides 里有 panels 的组件里选用的那个)能开，别的组件开了页面状态是 failed；
  // 显示方从 ctx.relay.serve('panels', …) 返回的把手上查询自身是否生效(active、watch)，待命期间不打开页面。
  // frames = 离屏渲染并交帧，window = 普通窗口；同一块面板全程序只有一页。组件停用时自动放开，页面由宿主留一段时间
  open(id: string, mode?: PanelMode): PanelFeed;
}

// ---------- 主进程组件的 ctx ----------

// 宿主给的各项；组件提供的服务由各约定的文件并入
export interface MainServices {
  panels: PanelsHostService;
  canvas: CanvasHostService;
  xr: XrService;                                // VR 运行时，见 xr.ts
  relay: RelayService;
  app: AppService;
  virtualMic: VirtualMicService;
  status: StatusService;
  state: StateService;                          // 本组件的状态，主窗口、面板页面里的部分读
  logs: LogsService;
  diagnostics: DiagnosticsService;
  storage: StorageService;
  bus: BusService;
  id: string;                                   // 本组件 id
  config: Record<string, unknown>;              // 本组件的设置，含解密后的 secret
  // 清单 requires 里必需的服务交出的设置：服务名 → 提供它的组件在设置项上写了 expose 的那些项(secret 是解密后的，没填是空串)；
  // 提供者一项都没写的服务名不在里面，可选的服务不给
  exposed: { readonly [service: string]: Readonly<Record<string, unknown>> | undefined };
  dataDir: string;                              // 数据文件夹(绝对路径)
  appDir: string;                               // 程序目录(随程序带的 vendor 等)
  log(text: string, level?: LogLevel): void;    // 写进运行日志；级别默认 info
}

export type MainContext = Context & MainServices;
