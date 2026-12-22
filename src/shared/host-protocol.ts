// 宿主(主进程)和组件进程之间的消息。

import type { Caller, LogEntry, LogLevel, Locale, PanelInfo, VirtualMicState } from './types.ts';
import type { Manifest, Text } from './manifest.ts';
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
  // 清单 requires 的服务交出的设置：服务名 → 设置项(含解密后的 secret)；提供者一项都没交出的服务名不在里面
  exposed: Record<string, Record<string, unknown>>;
}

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
  // serves = 清单 provides 里它是生效的提供者的那些服务名
  components: { id: string; name: Text; dir: string; manifest: Manifest; on: boolean; active: boolean; serves: string[] }[];
}

// 主进程组件要宿主做的事(带 req 的要回 reply)：开关一个组件、读写系统剪贴板
export type AppRequest =
  // component = 发这条消息的组件；id 的清单 provides 里要有 component 的清单 requires、uses 里写了的服务名，否则不执行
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
// pad = 手柄输入的一个事件，仅发送给手柄输入面板(清单声明了 panel.pieces)的页面
export type PanelInput =
  | { kind: 'move'; x: number; y: number; held: boolean }
  | { kind: 'down' | 'up'; x: number; y: number }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'leave' }
  | { kind: 'pad'; pad: PadInput };

// 手柄输入使用的键：扳机、握把、正面上方的键、正面下方的键、按下摇杆
export const PAD_KEYS = ['trigger', 'grip', 'high', 'low', 'stick'] as const;
export type PadKey = typeof PAD_KEYS[number];
export const PAD_SLOTS = 8;   // 右摇杆的方向数

// 手柄输入的一个事件：一只手按下或松开一个键；右摇杆推向一个方向(0 为正上方，按顺时针编号至 PAD_SLOTS - 1)，null = 回中
export type PadInput =
  | { kind: 'key'; hand: 'left' | 'right'; key: PadKey; down: boolean }
  | { kind: 'tilt'; slot: number | null };

// 手柄输入的一个事件(进程消息、页面 IPC)收窄；格式无效时为 null
export function readPad(raw: unknown): PadInput | null {
  if (!isObject(raw)) return null;
  const { kind, hand, key, down, slot } = raw;
  if (kind === 'key') {
    const k = PAD_KEYS.find(x => x === key);
    return (hand === 'left' || hand === 'right') && k && typeof down === 'boolean' ? { kind, hand, key: k, down } : null;
  }
  if (kind !== 'tilt') return null;
  if (slot === null) return { kind, slot };
  return typeof slot === 'number' && Number.isInteger(slot) && slot >= 0 && slot < PAD_SLOTS ? { kind, slot } : null;
}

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
  // 一条诊断摘要；token = 订阅号
  | { t: 'diagnostic'; id: string; token: number; event: Diagnostic }
  // shared = 指向宿主所提供版本的模块(名字 → 地址)；dataDir = 数据文件夹；panels = 面板目录；run = 本次应用运行的标识
  | { t: 'load'; components: HostComponent[]; info: AppInfo; panels: PanelInfo[]; shared: Record<string, string>; dataDir: string; appDir: string; run: string }
  | { t: 'apply'; components: HostComponent[] }   // 进程启动后组件列表变了：只加载、卸载、重载变了的
  | { t: 'stop' }                                 // 卸载全部组件，完成后回 stopped；之后宿主结束进程
  | { t: 'bus'; channel: string; data: unknown }
  | { t: 'reply'; req: number; value: unknown; error?: string }
  | { t: 'logs'; lines: LogEntry[] }                          // 新的日志行(启动时先补发已有的)
  | { t: 'info'; info: AppInfo }                              // 应用信息变了
  | { t: 'vmState'; state: VirtualMicState }                  // 虚拟麦克风的状态(进程启动时发送一次，此后仅在变化时发送)
  | { t: 'pnList'; panels: PanelInfo[] }                      // 面板目录变了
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

// 组件进程 → 宿主
export type FromProcess =
  | { t: 'diagnostics'; id: string; token: number; action: 'watch' | 'stop' | 'reset' | 'ack'; event?: string }
  | { t: 'exception'; id: string; stack: string }
  | { t: 'loaded'; id: string; error?: string; stack?: string }
  | { t: 'stopped' }                                          // 收到 stop 后，全部组件已卸载
  | { t: 'storage'; id: string; req: number; call: StorageOp }
  | { t: 'bus'; channel: string; data: unknown }
  | { t: 'log'; id: string; text: string; level?: LogLevel }
  | { t: 'status'; id: string; item: unknown }                // 组件上报的状态栏一项，null = 去掉
  | { t: 'state'; id: string; value: unknown }                // 组件发布的自己的状态(整份)，null = 清空(组件卸载完时发)
  | PanelRequest
  | AppRequest
  | VirtualMicRequest
  | RelayRequest
  | XrRequest;

// 一种消息的信封：by = 写着发送它的组件 id 的字段(没有的不带组件)，req = 必带请求号
interface Envelope {
  by?: 'id' | 'component';
  req?: true;
}

const BY_ID: Envelope = { by: 'id' };
const BY_COMPONENT: Envelope = { by: 'component' };

const ENVELOPES: Record<FromProcess['t'], Envelope> = {
  diagnostics: BY_ID, exception: BY_ID, loaded: BY_ID, stopped: {}, storage: { by: 'id', req: true }, bus: {}, log: BY_ID, status: BY_ID, state: BY_ID,
  pnOpen: BY_COMPONENT, pnCanvas: BY_COMPONENT, pnResize: BY_COMPONENT, pnClose: BY_COMPONENT, pnRelease: BY_COMPONENT, pnInput: BY_COMPONENT, pnPaint: BY_COMPONENT, pnFps: BY_COMPONENT,
  setOn: BY_COMPONENT, clipRead: { req: true }, clipWrite: {},
  vmBegin: { by: 'component', req: true }, vmAudio: BY_COMPONENT, vmEnd: BY_COMPONENT, vmCancel: BY_COMPONENT, vmForget: BY_COMPONENT,
  rvServe: BY_COMPONENT, rvClose: BY_COMPONENT, rvState: BY_COMPONENT, rvUse: {}, rvEvery: {}, rvCall: BY_COMPONENT, rvResult: { req: true },
  xrAcquire: BY_COMPONENT, xrRelease: BY_COMPONENT,
};
const ENVELOPE_OF = new Map<unknown, Envelope>(Object.entries(ENVELOPES));

// 组件进程发来的值是不是一条消息：种类认识，写发送组件的字段是字符串，必带的请求号是整数。
// 只核对信封；其余字段的内容由处理这条消息的部分按外部输入收窄
export function isFromProcess(raw: unknown): raw is FromProcess {
  if (!isObject(raw)) return false;
  const envelope = ENVELOPE_OF.get(raw['t']);
  if (!envelope) return false;
  if (envelope.by && typeof raw[envelope.by] !== 'string') return false;
  return !envelope.req || Number.isSafeInteger(raw['req']);
}
