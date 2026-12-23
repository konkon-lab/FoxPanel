// 宿主(主进程)和组件进程之间的消息。

import type { Caller, Locale, LogEntry, LogLevel, Text } from './public/base.ts';
import type { Manifest } from './public/manifest.ts';
import type { PanelInfo, VirtualMicState } from './types.ts';
import { isObject } from './util.ts';
import type { XrToProcess, XrRequest } from './xr-thread.ts';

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

// 要在组件进程里加载的组件
export interface HostComponent {
  id: string;
  file: string;                       // main 入口的绝对路径
  mtime: number;                      // 入口文件的修改时间(毫秒)，读不到时 0
  config: Record<string, unknown>;    // 本组件的设置，含解密后的 secret
  // 清单 requires 里必需的服务交出的设置：服务名 → 设置项(含解密后的 secret)；提供者一项都没交出的服务名不在里面
  exposed: Record<string, Record<string, unknown>>;
}

// 一个组件条目的签名：条目的任一项有变化(设置、交出的设置、入口文件的修改时间等)时不同。组件进程据此重新加载组件，宿主据此得知哪些组件将重新加载
export const signatureOf = (c: HostComponent): string => JSON.stringify(c);

export type StorageOp =
  | { op: 'get'; key: string }
  | { op: 'set'; key: string; value: unknown }
  | { op: 'delete'; key: string };

// 宿主推给全部组件进程的应用信息
export interface AppInfo {
  runtime?: { startupMs: number; gpuVendor: number | null };                             // 启动耗时(毫秒)、首选显卡的厂商编号
  version: string;                                                                       // 程序版本
  packaged: boolean;                                                                     // 是安装包里的程序，不是从源码启动的
  locale: Locale;                                                                        // 界面语言
  // 装着的全部组件，按组件顺序；on = 开关开着，active = 正在用(开着、必需的服务都有，皮肤和单选插槽的部件还须为被选用者)，
  // serves = 清单 provides 里它正在提供着的那些服务名：只用一个的，它是生效的提供者；全部提供者都用的(见 everyServices)，它在用
  components: { id: string; name: Text; dir: string; manifest: Manifest; on: boolean; active: boolean; serves: string[] }[];
}

// 主进程组件要宿主做的事(带 req 的要回 reply)：开关一个组件、读写系统剪贴板
export type AppRequest =
  // component = 发这条消息的组件；id 的清单 provides 里要有 component 的清单 requires 里写了的服务名，否则不执行
  | { t: 'setOn'; component: string; id: string; on: boolean }
  | { t: 'clipRead'; req: number }                                // 返回剪贴板中的文字，无法读取时返回空串
  | { t: 'clipWrite'; text: string };

// 虚拟麦克风：组件进程发给宿主的消息，由组件的 ctx.virtualMic 调用原样转发，参数由宿主收窄。component = 发送该消息的组件 id
export type VirtualMicRequest =
  | { t: 'vmBegin'; component: string; req: number; clip: number; mic: number }   // 以 reply 回复：已接受为 true
  | { t: 'vmAudio'; component: string; clip: number; pcm: Uint8Array }
  | { t: 'vmEnd'; component: string; clip: number }
  | { t: 'vmCancel'; component: string; clip: number }
  | { t: 'vmForget'; component: string };   // 调用过 begin 的组件已卸载：其排队中的声音全部丢弃(排在其发出的其他消息之后)

// 远程服务：组件进程发给宿主的。component = 发这条消息的组件 id
export type RelayRequest =
  | { t: 'rvServe'; component: string; name: string }                                   // 登记成 name 的提供方
  | { t: 'rvClose'; component: string; name: string }                                   // 撤销登记
  | { t: 'rvState'; component: string; name: string; state: unknown }                   // 提供方发布状态
  | { t: 'rvUse'; name: string; on: boolean }                                           // 这个进程订阅 / 退订 name 的状态
  | { t: 'rvEvery'; name: string; on: boolean }                                         // 这个进程订阅 / 退订 name 的全部提供方
  // 带 req 的等 reply；to = 交给哪个提供方(组件 id)，未指定时交给生效的提供方，该进程订阅了 name 的全部提供方时才可送达排序靠后的提供方；
  // wait = 等结果等多久(毫秒)，宿主夹在 15 秒到 60 秒之间，不写时 15 秒
  | { t: 'rvCall'; component: string; req?: number; name: string; to?: string; method: string; args: unknown[]; wait?: number }
  | { t: 'rvResult'; req: number; value?: unknown; error?: string };                    // 提供方回 rvInvoke 的结果

// 远程服务的一个提供方：组件 id 和它最近发布的状态(没发布过、发布的是 undefined 时为 null)
export interface RelayProvider {
  component: string;
  state: unknown;
}

// 面板页面怎么显示：frames = 离屏渲染、每一帧交给收帧的组件，window = 普通窗口
export const PANEL_MODES = ['frames', 'window'] as const;
export type PanelMode = typeof PANEL_MODES[number];

// 发给面板页面的指点事件。坐标是纹理像素(窗口方式下是页面像素)，宿主换成页面像素；
// move 的 held = 左键按着；wheel 的 dx、dy 是内容滚动的像素，dy 为正往下滚、dx 为正往右滚；leave = 指针移出了面板
// signal = 显示方给这块面板的页面的一条消息：内容由显示方和面板约定，核心不看，只限大小(SIGNAL_MAX)；页面自己收窄
export type PanelInput =
  | { kind: 'move'; x: number; y: number; held: boolean }
  | { kind: 'down' | 'up'; x: number; y: number }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'leave' }
  | { kind: 'signal'; data: unknown };

export const SIGNAL_MAX = 4096;   // 显示方给页面的一条消息存成 JSON 的大小上限(字节)

// 面板页面、画布页面的状态：在加载、加载好了、出错了(加载失败、渲染进程退出、开不了)、
// 页面已失效(面板不在目录中、打开画布页面的组件已停用、窗口已关闭或已转交其他进程)
export type PanelPageState = 'loading' | 'ready' | 'failed' | 'gone';

// 画布页面的 id：开它的组件 id、「/」、入口路径(组件 id 里没有「/」，和面板 id 不会相同)
export const canvasId = (component: string, entry: string): string => `${component}/${entry}`;

// 画布页面的入口路径是不是唯一的写法：各段用「/」分开，没有「.」段。同一个文件只有这一种写法，只对得上一个页面 id
export const isCanvasEntry = (entry: string): boolean => !entry.includes('\\') && entry.split('/').every(seg => seg !== '.');

// 画布页面的宽高(CSS 像素)、纹理倍数、帧率上限
export interface CanvasShape {
  width: number;
  height: number;
  scale: number;
  fps: number;
}

// 组件对面板页面、画布页面的操作；component = 发这条消息的组件，id = 页面 id(面板 id 或画布页面的 id)。
// pnOpen、pnCanvas 以外的只认这一页当前的收帧方(那个进程里的那个组件)发的
export type PanelRequest =
  | { t: 'pnOpen'; component: string; id: string; mode: PanelMode }
  // 开 component 自己的画布页面：entry 是它包里的入口路径，后四项见 CanvasShape
  | { t: 'pnCanvas'; component: string; entry: string; width: number; height: number; scale: number; fps: number }
  | { t: 'pnResize'; component: string; id: string; width: number; height: number }   // 改画布页面的宽高(CSS 像素)；面板页面不认
  | { t: 'pnClose'; component: string; id: string; linger: boolean }   // linger = 页面保留并进入保留期(组件停用)，否则销毁
  | { t: 'pnRelease'; component: string; id: string; seq: number }     // 这一帧用完了
  | { t: 'pnInput'; component: string; id: string; event: PanelInput }
  | { t: 'pnPaint'; component: string; id: string; on: boolean }       // 停画 / 恢复
  | { t: 'pnFps'; component: string; id: string; fps: number };

// 宿主 → 组件进程
export type ToProcess =
  // 一条诊断摘要；component = 本进程里订阅的组件，token = 订阅号
  | { t: 'diagnostic'; component: string; token: number; event: Diagnostic }
  // 进程启动时加载组件，在 info、pnList、vmState、logs 各一条当时的状态之后。
  // shared = 指向宿主所提供版本的模块(名字 → 地址)；dataDir = 数据文件夹；run = 本次应用运行的标识
  | { t: 'load'; components: HostComponent[]; shared: Record<string, string>; dataDir: string; appDir: string; run: string }
  | { t: 'apply'; components: HostComponent[] }   // 进程启动后组件列表变了：只加载、卸载、重载变了的
  | { t: 'stop' }                                 // 卸载全部组件，完成后回 stopped；之后宿主结束进程
  | { t: 'bus'; channel: string; data: unknown }
  | { t: 'reply'; req: number; value: unknown; error?: string }
  // 以下四条在进程启动时各发一条当时的状态，此后仅在变化时发送
  | { t: 'info'; info: AppInfo }                              // 应用信息
  | { t: 'pnList'; panels: PanelInfo[] }                      // 面板目录
  | { t: 'vmState'; state: VirtualMicState }                  // 虚拟麦克风的状态
  | { t: 'logs'; lines: LogEntry[] }                          // 日志行：启动时为内存里已有的，此后为新的
  // 以下四条是面板页面、画布页面的；component = 本进程里开这一页的组件，id = 页面 id(面板 id 或画布页面的 id)
  | { t: 'pnFrame'; component: string; id: string; seq: number; handle: string; width: number; height: number }   // 一帧：handle = 复制进本进程的 NT 句柄(十进制)，宽高是这一帧纹理的像素
  | { t: 'pnDrop'; component: string; id: string; seq: number }                  // 宿主已释放该帧(持有的帧过多)，不可再使用
  | { t: 'pnSize'; component: string; id: string; width: number; height: number }   // 这一页的纹理像素(窗口方式下是页面像素)
  | { t: 'pnState'; component: string; id: string; state: PanelPageState; detail?: string }
  // 订阅了的远程服务：生效的提供方的组件 id(没有时 null)和它的状态(没有提供方、它还没发布过时 null)
  | { t: 'rvState'; name: string; state: unknown; provider: string | null }
  | { t: 'rvList'; name: string; list: RelayProvider[] }      // 订阅了全部提供方的远程服务：登记了的提供方，按组件顺序
  // 本进程里 component 对 name 的登记生效没有：生效的是同名提供者中被选用的那个(见 relay.ts)，on 为假表示没生效。登记时发一次，之后变了才发
  | { t: 'rvActive'; name: string; component: string; on: boolean }
  // 远程服务的一次调用：component = 本进程里的提供方，caller = 宿主填的调用者；带 req 的要回 rvResult
  | { t: 'rvInvoke'; req?: number; name: string; component: string; method: string; args: unknown[]; caller: Caller }
  | XrToProcess;

// 组件进程 → 宿主。component = 发送该消息的组件 id；log、exception 来自进程自身时为空串
export type FromProcess =
  | { t: 'diagnostics'; component: string; token: number; action: 'watch' | 'stop' | 'reset' | 'ack'; event?: string }
  | { t: 'exception'; component: string; stack: string }
  | { t: 'loaded'; component: string; error?: string; stack?: string }
  | { t: 'stopped' }                                          // 收到 stop 后，全部组件已卸载
  | { t: 'storage'; component: string; req: number; call: StorageOp }
  | { t: 'bus'; channel: string; data: unknown }
  | { t: 'log'; component: string; text: string; level?: LogLevel }
  | { t: 'status'; component: string; item: unknown }         // 组件上报的状态栏一项，null = 去掉
  | { t: 'state'; component: string; value: unknown }         // 组件发布的自己的状态(整份)，null = 清空(组件卸载完时发)
  | PanelRequest
  | AppRequest
  | VirtualMicRequest
  | RelayRequest
  | XrRequest;

// 组件进程发给宿主的一种消息
export type Kind = FromProcess['t'];

// 一种消息的信封：part = 宿主端处理它的部分(host = 组件进程的宿主端自身)，sender = 必带发送它的组件的 id(component)，req = 必带请求号，
// stopping = 进程停止期间(组件逐个卸载时)仍处理
export interface Envelope {
  readonly part: string;
  readonly sender?: true;
  readonly req?: true;
  readonly stopping?: true;
}

const MIC = { part: 'virtualMic', sender: true } as const;
const PAGES = { part: 'pages', sender: true } as const;
const RELAY = { part: 'relay', sender: true } as const;

export const ENVELOPES = {
  loaded: { part: 'host', sender: true }, stopped: { part: 'host' }, bus: { part: 'host' },
  storage: { part: 'host', sender: true, req: true, stopping: true },
  log: { part: 'host', sender: true, stopping: true }, exception: { part: 'host', sender: true, stopping: true },
  diagnostics: { part: 'diagnostics', sender: true }, status: { part: 'status', sender: true }, state: { part: 'state', sender: true },
  pnOpen: PAGES, pnCanvas: PAGES, pnResize: PAGES, pnClose: PAGES, pnRelease: PAGES, pnInput: PAGES, pnPaint: PAGES, pnFps: PAGES,
  setOn: { part: 'app', sender: true }, clipRead: { part: 'app', req: true }, clipWrite: { part: 'app' },
  vmBegin: { part: 'virtualMic', sender: true, req: true }, vmAudio: MIC, vmEnd: MIC, vmCancel: MIC, vmForget: MIC,
  rvServe: RELAY, rvClose: RELAY, rvState: RELAY, rvUse: { part: 'relay' }, rvEvery: { part: 'relay' }, rvCall: RELAY, rvResult: { part: 'relay', req: true },
  xrAcquire: { part: 'xr', sender: true }, xrRelease: { part: 'xr', sender: true, stopping: true },
} as const satisfies Record<Kind, Envelope>;
export const envelopeOf = (t: Kind): Envelope => ENVELOPES[t];
const ENVELOPE_OF = new Map<unknown, Envelope>(Object.entries(ENVELOPES));

// 宿主端处理消息的部分，和其中一个部分处理的各种消息
export type PartName = typeof ENVELOPES[Kind]['part'];
export type KindOf<P extends PartName> = { [K in Kind]: typeof ENVELOPES[K]['part'] extends P ? K : never }[Kind];

// 核对过信封的一种消息：仅列出核对过的字段，其余字段为 unknown
type Checked<K extends Kind> = { readonly t: K }
  & (typeof ENVELOPES[K] extends { readonly sender: true } ? { readonly component: string } : unknown)
  & (typeof ENVELOPES[K] extends { readonly req: true } ? { readonly req: number } : unknown)
  & { readonly [field: string]: unknown };

// 宿主收到的消息。接收方的形参写作 Received<KindOf<部分名>>：信封表里把一种消息改归其他部分时，接收方的代码随之报错
export type Received<K extends Kind = Kind> = { [P in K]: Checked<P> }[K];

// 组件进程发来的值是否为一条消息：种类认识，发送组件的 id 是字符串，必带的请求号是整数。
// 只核对信封；其余字段的内容由处理这条消息的部分按外部输入收窄
export function isReceived(raw: unknown): raw is Received {
  if (!isObject(raw)) return false;
  const envelope = ENVELOPE_OF.get(raw['t']);
  if (!envelope) return false;
  if (envelope.sender && typeof raw['component'] !== 'string') return false;
  return !envelope.req || Number.isSafeInteger(raw['req']);
}
