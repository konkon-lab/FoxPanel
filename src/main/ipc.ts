// 页面发来的 IPC 的注册和策略：每个通道允许哪些页面调用、第一个参数核对什么。发送方没登记或不在名单里、消息不是页面的主框架发的、
// 媒体页面、面板页面或画布页面用了不是自己加载的组件 id、往不是自己组件的总线频道发、登记接收其他组件的总线频道、
// 用了自己的组件没在清单里写的远程服务，
// 都不处理，并写一行警告日志。

import { hearsChannel, ownsChannel, ownsComponent, usesRemote, type SenderInfo, type SenderKind, type Senders } from './senders.ts';
import { throttle, WARN_MS } from '../shared/throttle.ts';
import type { IPC, PAGE_IPC } from '../shared/types.ts';
import type { Log } from './logs.ts';

// 第一个参数的几种核对：allows 判断发送方能不能用这个值，why 是不能用时的原因
const FIRST = {
  // 组件 id：媒体页面、面板页面、画布页面只能填自己加载的组件
  component: { allows: ownsComponent, why: 'component id is not loaded' },
  // 发往的总线频道：媒体页面、面板页面、画布页面的频道要以自己加载的某个组件 id 加「/」开头
  send: { allows: ownsChannel, why: 'bus channel does not start with a component id loaded' },
  // 待登记接收的总线频道：媒体页面、面板页面、画布页面只能登记自己加载的组件的频道和核心的通知(core/ 开头)
  listen: { allows: hearsChannel, why: 'bus channel belongs to a component that is not loaded' },
  // 远程服务名：媒体页面、面板页面、画布页面只能用自己加载的组件在清单 requires 里写了的名字
  remote: { allows: usesRemote, why: 'remote service is not declared by a component loaded' },
} satisfies Record<string, { allows: (info: SenderInfo, value: unknown) => boolean; why: string }>;

// 一个通道的调用权限
export interface ChannelPolicy {
  readonly kinds: readonly SenderKind[];        // 能调用的页面
  readonly first: keyof typeof FIRST | null;    // 第一个参数按哪一种核对；null = 不核对
}

const PAGES: readonly SenderKind[] = ['media', 'panel', 'canvas'];    // 用窄 preload 的三种页面
const ALL: readonly SenderKind[] = ['window', 'media', 'panel', 'canvas'];

const NONE: ChannelPolicy = { kinds: [], first: null };               // 主进程推给页面的通道：页面不能往里发
const WINDOW: ChannelPolicy = { kinds: ['window'], first: null };     // 主窗口可以使用任意组件，参数不核对
const PANEL: ChannelPolicy = { kinds: ['panel'], first: null };

// 通道的键：IPC 与 PAGE_IPC 的键的并集(两边同名的键是同一个通道)
export type Channel = keyof typeof IPC | keyof typeof PAGE_IPC;

// 每个通道的调用权限(键和 IPC、PAGE_IPC 的键一一对应)
export const POLICY: Readonly<Record<Channel, ChannelPolicy>> = {
  init: WINDOW,
  language: WINDOW,
  settingsEvent: NONE,
  compList: WINDOW,
  compListEvent: NONE,
  compPick: WINDOW,
  compInstall: WINDOW,
  compRemove: WINDOW,
  compSet: WINDOW,
  compSecret: WINDOW,
  compDevAdd: WINDOW,
  compRemoveUnusable: WINDOW,
  compOpenFolder: WINDOW,
  compHostRestart: WINDOW,
  xrRestart: WINDOW,
  storageCall: { kinds: ALL, first: 'component' },
  busSend: { kinds: ALL, first: 'send' },
  busEvent: NONE,
  busListen: { kinds: PAGES, first: 'listen' },
  updateState: WINDOW,
  updateEvent: NONE,
  updateCheck: WINDOW,
  updateDownload: WINDOW,
  updateInstall: WINDOW,
  compSecretReveal: WINDOW,
  compNpm: WINDOW,
  marketSearch: WINDOW,
  marketInfo: WINDOW,
  windowPlan: WINDOW,
  windowPlanEvent: NONE,
  logList: WINDOW,
  logEvent: NONE,
  dirList: WINDOW,
  dirMake: WINDOW,
  logWrite: { kinds: ALL, first: 'component' },
  openExternal: WINDOW,
  winMinimize: WINDOW,
  winMaximize: WINDOW,
  winClose: WINDOW,
  closeAsk: NONE,
  closeAnswer: WINDOW,
  closeHandler: WINDOW,
  setApp: WINDOW,
  graphics: WINDOW,
  virtualMic: WINDOW,
  virtualMicAct: WINDOW,
  virtualMicEvent: NONE,
  openDataDir: WINDOW,
  statsEvent: NONE,
  relayUse: { kinds: PAGES, first: 'remote' },
  relayCall: { kinds: PAGES, first: 'remote' },
  relayEvent: NONE,
  stateList: { kinds: ['window', 'panel'], first: null },
  stateEvent: NONE,
  plan: { kinds: PAGES, first: null },
  look: { kinds: PAGES, first: null },
  lookEvent: NONE,
  setDark: PANEL,
  visibleEvent: NONE,
  signalEvent: NONE,
  hide: PANEL,
  resize: PANEL,
};

// 一条消息里用到的部分：发来的窗口(webContents 的 id 和主框架)、消息所在的框架
export interface IpcEvent {
  readonly sender: { readonly id: number; readonly mainFrame: unknown };
  readonly senderFrame: unknown;
}

export type IpcHandler = (e: IpcEvent, ...args: unknown[]) => unknown;
export type IpcListener = (e: IpcEvent, ...args: unknown[]) => void;

// ipcMain 里用到的两个方法
export interface IpcMainLike {
  handle(channel: string, fn: IpcHandler): void;
  on(channel: string, fn: IpcListener): unknown;
}

export interface IpcDeps {
  ipcMain: IpcMainLike;
  senders: Senders;
  log: Log;
  now(): number;   // 当前时间(毫秒)，警告的限频用
}

export interface Ipc {
  // 有返回值的调用(页面用 invoke)；不处理时调用方得到一个错误
  handle(channel: string, policy: ChannelPolicy, fn: IpcHandler): void;
  // 单向消息(页面用 send)；不予处理时丢弃
  on(channel: string, policy: ChannelPolicy, fn: IpcListener): void;
}

// 这条消息不处理的原因；可以处理时为 null
function refusal({ kinds, first }: ChannelPolicy, info: SenderInfo | undefined, e: IpcEvent, args: readonly unknown[]): string | null {
  if (!info || !kinds.includes(info.kind)) return `sender ${info?.kind ?? 'unknown'} is not allowed`;
  if (e.senderFrame !== e.sender.mainFrame) return `not from the main frame of the ${info.kind} page`;
  if (first !== null && !FIRST[first].allows(info, args[0])) return `${FIRST[first].why} on the ${info.kind} page`;
  return null;
}

export function createIpc(deps: IpcDeps): Ipc {
  const fresh = throttle(WARN_MS, deps.now);

  // 检查消息是否可处理；不可处理时写入警告(同一个通道的同一个原因限频)并返回 false
  const allowed = (channel: string, policy: ChannelPolicy, e: IpcEvent, args: readonly unknown[]): boolean => {
    const why = refusal(policy, deps.senders.get(e.sender.id), e, args);
    if (why === null) return true;
    if (fresh(`${channel} ${why}`)) deps.log(`ipc ${channel} refused: ${why}`, 'warn');
    return false;
  };

  return {
    handle(channel, policy, fn) {
      deps.ipcMain.handle(channel, (e, ...args) => {
        if (!allowed(channel, policy, e, args)) throw new Error(`不允许调用 ${channel}`);
        return fn(e, ...args);
      });
    },
    on(channel, policy, fn) {
      deps.ipcMain.on(channel, (e, ...args) => {
        if (allowed(channel, policy, e, args)) fn(e, ...args);
      });
    },
  };
}
