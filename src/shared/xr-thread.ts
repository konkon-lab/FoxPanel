// VR 运行时的低频控制消息：组件进程 ↔ 核心(经组件进程的端口)，主线程 ↔ 运行时工作线程(经专用的 MessagePort)。
// 逐帧的数据不走这里，走每个组件一段的共享内存(xr-channel.ts)。

import type { LogLevel } from './public/base.ts';
import type { XrOptions } from './public/xr.ts';
import { isObject } from './util.ts';
import { SPACES } from './xr-codes.ts';

// 一次取用的选项，各项齐全：组件没写的由组件进程补上默认值，核心和运行时只核对
export type XrWants = Required<XrOptions>;

// 消息里的取用选项收窄：spaces 是 SPACES 里的空间名(去重，按 SPACES 的次序)，frames、eyes 是布尔；缺少一项或有一项不合格时为 null
export function readWants(raw: unknown): XrWants | null {
  if (!isObject(raw)) return null;
  const { spaces, frames, eyes } = raw;
  if (!Array.isArray(spaces) || typeof frames !== 'boolean' || typeof eyes !== 'boolean') return null;
  const list = SPACES.filter(s => spaces.includes(s));
  return list.length === new Set(spaces).size ? { spaces: list, frames, eyes } : null;
}

// ---------- 组件进程 ↔ 核心 ----------

// 组件进程 → 核心。component = 发这条消息的组件；lease = 取用编号(组件进程里按取用递增)，同一个组件的各次取用按它区分
export type XrRequest =
  | { t: 'xrAcquire'; component: string; lease: number; options: XrWants }
  | { t: 'xrRelease'; component: string; lease: number };

// 核心 → 组件进程，lease 是所属的那次取用。取用在组件放掉之前一直算数，运行时停了又起来时核心为它重新取用。
// xrLink：段和快照事件已复制进本进程(句柄值，十进制)；size 是段的字节数。
// 运行时重起后会为仍取用着的组件再发一次，组件换用新的段；不是当前取用的，组件关掉交来的句柄。
// xrDown：运行时的线程退出了(随后重起，或连续退出后停下、等手动重启)，交来过的段之后没人写；组件停用它，等下一次 xrLink。
// xrFailed：这次取用结束了(选项不合格、进程打不开这类取用不成的情况)，之后不会再有它的 xrLink；组件要用时重新取用。
// xrReleased：组件放掉的这次取用运行时已经收掉，它的事件队列之后没人写；组件读完队列里剩下的(关掉交来的图像段)再关掉段
export type XrToProcess =
  | { t: 'xrLink'; component: string; lease: number; mapping: string; event: string; size: number }
  | { t: 'xrDown'; component: string; lease: number }
  | { t: 'xrFailed'; component: string; lease: number; reason: string }
  | { t: 'xrReleased'; component: string; lease: number };

// ---------- 主线程 ↔ 运行时工作线程 ----------

// 一个组件包里的动作声明(vr/actions.json 和 vr/bindings_*.json 所在的文件夹)
export interface XrFragment {
  component: string;
  dir: string;           // 组件文件夹(绝对路径)
}

export const SIM_ENV = 'FOXPANEL_VR_SIM';   // 环境变量：模拟模式的脚本的路径

// 运行时开始时要的
export interface XrStart {
  appKey: string;        // 应用键
  dataDir: string;       // 数据文件夹：合成的动作清单、应用清单写在它的 xr/ 下
  exe: string;           // 程序的可执行文件(登记应用清单用)
  args: string;          // 启动参数(源码运行时是程序目录)；没有时为空串
  dll: string;           // openvr_api.dll 的路径
  sim: string | null;    // 模拟模式的脚本(SIM_ENV)；null = 连真的 SteamVR
  fragments: XrFragment[];
}

// 主线程和工作线程之间，一次取用由 component、lease、pid(取用它的组件进程)三项指明：
// 取用编号在各组件进程里各自递增，组件换了进程时前后两次取用的编号可以相同。

// 主线程 → 工作线程
export type ToRuntime =
  | { t: 'start'; start: XrStart }
  // created 是进程 pid 的创建时间(FILETIME，十进制)
  | { t: 'acquire'; component: string; lease: number; pid: number; created: string; options: XrWants }
  | { t: 'release'; component: string; lease: number; pid: number }
  // 组件进程退出了：这个进程里尚未放掉的取用均不再有效
  | { t: 'left'; pid: number }
  | { t: 'fragments'; fragments: XrFragment[] }                    // 装着的组件变了
  // 页面的一帧：id 是页面 id(面板 id，或画布页面的「组件 id/入口路径」)，handle 是共享纹理的 NT 句柄(本进程里的，十进制)，
  // repaint 是交出这一帧时最近一次重画请求的编号(见 CanvasFeed.repaint)，没有请求过时为 0
  | { t: 'frame'; id: string; seq: number; handle: string; width: number; height: number; repaint: number }
  | { t: 'gone'; id: string }                                      // 页面没了，它的帧不会再来
  | { t: 'stop' };                                                 // 收尾后退出

// 运行时要的一个页面：component 取用了它(面板页面须是这个组件开的，画布页面须是这个组件自己的)
export interface XrWanted {
  component: string;
  id: string;
}

// 工作线程 → 主线程
export type FromRuntime =
  | { t: 'linked'; component: string; lease: number; pid: number; mapping: string; event: string; size: number }   // 句柄已复制进进程 pid
  | { t: 'failed'; component: string; lease: number; pid: number; reason: string }
  | { t: 'released'; component: string; lease: number; pid: number }   // 放掉(release)处理完了：这次取用的事件队列之后不再写
  | { t: 'wanted'; pages: XrWanted[] }                             // 现在要哪些页面的帧(整份)
  | { t: 'release'; id: string; seq: number }                      // 这一帧用完了
  // 一行日志：component 是它所属的组件，运行时自己的为空串；text 不带「vr: 」，主线程记日志时加上
  | { t: 'log'; component: string; text: string; level: LogLevel };
