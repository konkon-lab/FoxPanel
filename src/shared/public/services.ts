// 组件看得到的类型：各运行环境共用的服务(组件数据、总线、组件状态)和远程服务。

import type { ShallowRef } from 'vue';
import type { Caller } from './base.ts';

// 组件数据的一次读写
export type StorageOp =
  | { op: 'get'; key: string }
  | { op: 'set'; key: string; value: unknown }
  | { op: 'delete'; key: string };

// 组件自己的数据(JSON 值)，页面和主进程两侧是同一份；卸载组件时删除
export interface StorageService {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

// 页面和主进程组件之间的消息；频道名用「组件id/名字」。面板页面、媒体页面、画布页面里只能发、只能收这一页加载的组件的频道，
// 一条消息存成 JSON 不超过 256 KB。core/ 开头的频道是核心发的通知(页面也能收)：core/component-removed = 一个组件卸载完了，数据是它的 id
export interface BusService {
  send(channel: string, data?: unknown): void;
  on(channel: string, fn: (data: unknown) => void): () => void;   // 返回取消函数；组件卸载时自动取消
}

// 本组件的状态(主窗口、面板页面里读)：主进程部分用 ctx.state.set 发布的最新一份，响应式；
// 没发布过、主进程部分不在(没加载、卸载了、进程退出了)时为 null。值是 unknown，自己收窄。媒体页面、画布页面里没有
export interface ReadStateService {
  readonly value: ShallowRef<unknown>;
}

// 约定好的远程服务：名字 → 状态和能调的方法。各约定的文件把自己的条目并入，别的组件同样用声明合并往里加自己的：
// declare module '@konkon-lab/foxpanel-sdk' { interface RemoteMap { 名字: { state: …; calls: … } } }
export interface RemoteMap {}

// 一个方法的参数和结果(结果是 promise 时取它给出的值)
type CallArgs<F> = F extends (...args: infer A) => unknown ? A : never;
type CallResult<F> = F extends (...args: never[]) => infer R ? Awaited<R> : never;

// 用一个远程服务：读它的状态、调它的方法。S 是状态，M 是方法表。
// 方法名由字母、数字、下划线、$ 组成，不以数字开头，最长 64 个字符；参数是普通数据(普通对象、数组、基本类型、BigInt、二进制缓冲和它的视图)，
// 存成 JSON 不超过 64 KB(二进制按字节数算)。不合格的调用宿主不转给提供方。结果按结构化克隆原样交回，宿主不看内容、不限大小
export interface Remote<S, M> {
  readonly state: Readonly<S> | null;             // 没有提供者、或它还没发布过时为 null；页面里是响应式的(Vue)
  readonly provider: string | null;               // 生效的提供方的组件 id，没有生效的提供方时为 null；页面里是响应式的(Vue)
  // 生效的提供方发布了状态、或生效的提供方换了时回调(登记时不调)：每次发布各回调一次，按发布的先后，内容和上一份一样的也回调。
  // 返回取消函数，组件卸载时自动取消
  watch(fn: (state: Readonly<S> | null) => void): () => void;
  // 等结果：方法名或参数不合格、没有提供者、方法不存在、提供方出错或已停止、生效的提供方变更、超时(默认 15 秒，见 RemoteOptions)未返回时失败
  call<K extends keyof M>(method: K, ...args: CallArgs<M[K]>): Promise<CallResult<M[K]>>;
  // 不等结果：交给宿主就返回，同一个组件进程或页面发的按先后送到提供方；无法送达(没有提供者、方法名或参数不合格)时忽略
  tell<K extends keyof M>(method: K, ...args: CallArgs<M[K]>): void;
}

// 远程服务的一个提供方：组件 id 和它发布的状态(还没发布过时为 null)
export interface Provided<S> {
  readonly component: string;
  readonly state: Readonly<S> | null;
}

// 用一个远程服务的全部提供方(同一个名字由几个组件各自实现、同时都在用的服务；清单 requires 里给它写 { "every": true })：
// 读名单和各自的状态，指定组件调它的方法。方法名和参数的要求同 Remote；component 不在名单里时等结果的调用失败、不等结果的调用予以忽略。
// 等结果的调用在该提供方撤销或重新登记、其组件停用或停止、超时未返回时失败；生效的提供方换了不影响它
export interface RemoteEvery<S, M> {
  readonly list: readonly Provided<S>[];          // 登记了的提供方，按组件顺序；宿主通知之前为空
  // 名单变了、或哪个提供方发布了状态时回调(登记时不调)：每次发布各回调一次，按发布的先后，内容和上一份一样的也回调；
  // 其他提供方发布时，同一份状态会随名单再次回调。返回取消函数，组件卸载时自动取消
  watch(fn: (list: readonly Provided<S>[]) => void): () => void;
  call<K extends keyof M>(component: string, method: K, ...args: CallArgs<M[K]>): Promise<CallResult<M[K]>>;
  tell<K extends keyof M>(component: string, method: K, ...args: CallArgs<M[K]>): void;
}

// 提供方的实现：一个普通对象，方法是它自己的属性；第一个参数是宿主填的调用者，其余参数以 unknown 接收，由实现自行收窄
export type Served<M> = { [K in keyof M]: (caller: Caller, ...args: unknown[]) => unknown };

// 提供方手里的把手
export interface Serving<S> {
  // 这个登记生效着。只用一个的服务：本组件是这个名字选用的提供者；没有选用记录时，同名的提供者(在用、清单 provides 里有这个名字的组件)
  // 只有它一个。这样的登记发布的状态 use 的订阅方看得到，调用都交给它。
  // 全部提供者都用的服务(有装着的组件在清单 requires 里给它写了 { "every": true })：登记均生效。
  // 待命时(选用的不是它)、宿主尚未通知时、撤销之后为 false
  readonly active: boolean;
  watch(fn: (active: boolean) => void): () => void;   // 是否生效发生变化时回调(登记时不调用)；返回取消函数，撤销登记或组件卸载时自动取消
  // 这个登记被用着：登记生效，并且有在用的组件在清单 requires 里写了这个名字(按清单算，不看实际订阅)。
  // 宿主尚未通知时、撤销之后为 false
  readonly used: boolean;
  // used 变了时回调(登记时不调用，订阅后自己读一次 used)；返回取消函数，撤销登记或组件卸载时自动取消
  watchUsed(fn: (used: boolean) => void): () => void;
  // 发布状态(整份)：生效时发给 use 的订阅方，待命期间发布的状态，在生效后由订阅方接收最近一份；用 every 的组件在名单里随时看得到。
  // 发到订阅方的每次发布，订阅方的 watch 各回调一次，按发布的先后；宿主不合并、不比较内容
  publish(state: S): void;
  close(): void;                                  // 撤销登记；组件卸载时自动撤销
}

// 取一个远程服务的把手时的选项
export interface RemoteOptions {
  // 这个把手发的等结果的调用(call)等多久(毫秒)：宿主夹在 15 秒到 60 秒之间，不写时 15 秒
  waitMs?: number;
}

// 面板页面、画布页面、媒体页面里的组件的 ctx.relay：只能用，不能提供。名字要在这一页某个组件清单的 requires 里，等结果的调用等 15 秒
export interface PageRelayService {
  // 使用生效的提供方，用于只用一个的服务；全部提供者都用的服务取到的状态和 provider 一直是 null，调用失败
  use<N extends keyof RemoteMap>(name: N): Remote<RemoteMap[N]['state'], RemoteMap[N]['calls']>;
}

// 主进程组件的 ctx.relay。use 和 every 的名字要写在本组件清单的 requires 里(没有它也能工作的写成可选的)，没写时抛出异常
export interface RelayService extends PageRelayService {
  // 同一个组件对同一个名字再取一次时，后一次给的 waitMs 对这个名字起作用，没给时沿用之前给的
  use<N extends keyof RemoteMap>(name: N, options?: RemoteOptions): Remote<RemoteMap[N]['state'], RemoteMap[N]['calls']>;
  // 这个名字的全部提供方，名字在清单 requires 里写 { "every": true }。options 同 use，和 use 的把手各记各的
  every<N extends keyof RemoteMap>(name: N, options?: RemoteOptions): RemoteEvery<RemoteMap[N]['state'], RemoteMap[N]['calls']>;
  // 登记成提供方，清单的 provides 里要有 name。全部提供者都用的服务，登记均生效。
  // 只用一个的服务，同名的提供者有几个在用时，所选用的提供者生效，其余处于待命状态：
  // 用户选用了别的才换；所选用的提供者停用或未登记(加载出错、尚未加载完成)时，其他提供者不替代生效，没有选用记录而在用的不止一个时都不生效。
  // 是否生效通过返回的把手查询(active、watch)
  serve<N extends keyof RemoteMap>(name: N, impl: Served<RemoteMap[N]['calls']>): Serving<RemoteMap[N]['state']>;
}
