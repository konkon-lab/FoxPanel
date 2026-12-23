// 组件进程宿主端的能力接口。在主进程里有自己的状态、或替组件执行操作的各项能力(远程服务、面板页面、VR 运行时的取用、应用信息和通用请求、状态栏项)
// 各是一个 HostPart：处理归它的消息(归属见 host-protocol.ts 的 ENVELOPES)，组件不再运行、进程停止或退出时收到通知。
// 进程自身的事(加载结果、停止、日志、异常、组件数据、总线)由 ComponentHost 处理。这里只有类型，不导入 electron。

import type { Kind, KindOf, PartName, Received, ToProcess } from '../../shared/host-protocol.ts';

// 一个组件进程，由 ComponentHost 实现；各部分只取用到的几项
export interface PartHost {
  readonly pid: number | undefined;                           // 进程未运行时为 undefined
  post(m: ToProcess): void;                                   // 发给这个进程(进程未运行时丢弃)
  reply(req: number, value: unknown, error?: string): void;   // 回这个进程带 req 的请求；error 有值时返回失败
  runs(id: string): boolean;                                  // 这个进程里有这个组件
}

// 组件不再由所在的进程运行的原因：removed = 不在该进程的组件列表里(移出、进程停止或意外退出)，reloading = 条目有变化，进程将重新加载它
export type LeaveReason = 'removed' | 'reloading';

export interface HostPart<K extends Kind = Kind> {
  // 进程发来的一条归本部分的消息：信封已核对，其余字段按外部输入收窄；发送组件是否在这个进程里由本部分核对(各部分失败时的回复不同)
  message(m: Received<K>, host: PartHost): void;
  componentLeft?(id: string, why: LeaveReason): void;   // 组件不再由所在的进程运行
  hostGone?(host: PartHost): void;                      // 进程开始停止或已意外退出；其组件的 componentLeft 在此之前发出
  hostExited?(host: PartHost): void;                    // 进程已退出
  planned?(ids: ReadonlySet<string>): void;             // 全部进程要运行的组件有变化
}

// 宿主端的全部部分：信封表里出现的每个部分名各一项
export type HostParts = { readonly [P in Exclude<PartName, 'host'>]: HostPart<KindOf<P>> };
