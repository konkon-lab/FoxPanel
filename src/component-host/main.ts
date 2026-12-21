// 组件进程(utilityProcess)：全部主进程组件在此运行，Cordis 根上下文 + 宿主服务；和宿主之间用 parentPort 传消息。
// 组件列表变化时仅卸载、加载、重载有变化的组件(设置或入口文件变化即视为变化)，其他组件保持不变。

import { Context, type Fiber, type Plugin } from 'cordis';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import type {
  AppService, CanvasHostService, LogEntry, LogsService, PanelFeed, PanelFrame, PanelsHostService, RelayService, RemoteOptions, Serving, StateService, StatusService,
  VirtualMicService,
} from '@konkon-lab/foxpanel-sdk';
import { createBus, relayOver, storageOver, WAIT_LOG_MS, waitingFor, waitingText, type EveryCore, type RemoteCore } from '../shared/component-services.ts';
import { canvasId, type AppInfo, type FromProcess, type HostComponent, type PanelPageState, type RelayProvider, type ToProcess } from '../shared/host-protocol.ts';
import { LOG_KEEP, type Caller, type PanelInfo, type VirtualMicState } from '../shared/types.ts';
import { errorText } from '../shared/util.ts';
import { handles } from './handles.ts';
import { Owned } from './owned.ts';
import { ServedTable } from './served.ts';
import { loadNative, XrHost } from './xr.ts';
import type { DiagnosticsService } from '@konkon-lab/foxpanel-sdk';

const port = process.parentPort;
const post = (m: FromProcess): void => port.postMessage(m);

let appInfo: AppInfo = { version: '', packaged: false, locale: 'zh-Hans', components: [] };   // 宿主推来的应用信息(load 消息到之前是空的)
const appListeners = new Set<{ id: string; fn: (info: AppInfo) => void }>();   // 应用信息变化时调用的回调，id 为登记该回调的组件
let panelList: readonly PanelInfo[] = [];   // 宿主推来的面板目录
const panelListeners = new Set<{ id: string; fn: (list: readonly PanelInfo[]) => void }>();   // 面板目录变化时调用的回调，id 为登记该回调的组件
let micState: VirtualMicState | null = null;   // 宿主推来的虚拟麦克风状态(第一条 vmState 到之前为 null)
const micListeners = new Set<{ id: string; fn: (state: VirtualMicState) => void }>();   // 虚拟麦克风状态变化时调用的回调，id 为登记该回调的组件
let dataDir = '';
let appDir = '';
const logLines: LogEntry[] = [];   // 宿主转发的日志行(最近 LOG_KEEP 行)，保留以补发给新的监听者
const logListeners = new Set<(line: LogEntry) => void>();
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();   // 等宿主回复的请求
let nextReq = 0;

const root = new Context();

// 记一行出错日志：id 是出错的组件(空 = 宿主)，what 是当时在做的事
function logError(id: string, what: string, e: unknown): void {
  post({ t: 'exception', id, stack: stackOf(e) });
  post({ t: 'log', id, text: `${what}: ${errorText(e)}`, level: 'error' });
}

function stackOf(e: unknown): string {
  return e instanceof Error && typeof e.stack === 'string' ? e.stack.slice(0, 8192) : '';
}

// 调组件的代码：出错只记日志
function guard(id: string, what: string, fn: () => unknown): void {
  try {
    const r = fn();
    if (r instanceof Promise) r.catch((e: unknown) => logError(id, what, e));
  } catch (e) {
    logError(id, what, e);
  }
}

// 发一条要宿主回复(reply)的消息
function ask(make: (req: number) => FromProcess): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = ++nextReq;
    pending.set(req, { resolve, reject });
    post(make(req));
  });
}

// 总线：本进程的组件之间直接送达，同时经宿主转给别的进程和页面
const bus = createBus(
  (channel, data) => post({ t: 'bus', channel, data }),
  (channel, e) => logError('', `bus ${channel}`, e),
);

// 组件里 import 这些模块(cordis、koffi 等)时解析为宿主提供的模块：组件安装在数据文件夹中，无法解析程序自带的 node_modules
function shareModules(shared: Record<string, string>): void {
  const hook = `const M = ${JSON.stringify(shared)}; export async function resolve(s, c, next) { return Object.hasOwn(M, s) ? { url: M[s], shortCircuit: true } : next(s, c); }`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
}

// 以下是各组件自己的服务：id 是组件 id，owner 记录卸载时需释放的资源

// 应用信息和对应用的操作：启停一个组件(可启停的范围由宿主决定)、系统剪贴板
const appFor = (id: string, owner: Owned): AppService => ({
  get info() { return appInfo; },
  watch(fn) {
    const mine = { id, fn };
    appListeners.add(mine);
    return owner.add(() => appListeners.delete(mine));
  },
  setOn: (target, on) => post({ t: 'setOn', component: id, id: String(target), on: on === true }),
  clipboard: {
    read: () => ask(req => ({ t: 'clipRead', req })) as Promise<string>,
    write: text => post({ t: 'clipWrite', text: String(text) }),
  },
});

// 组件提交的一块采样 → 仅含该段字节的 Uint8Array(原样传递视图会将整个底层缓冲区一并传给宿主)；
// 非二进制数据、底层缓冲区已转移(detached)时为 null
function pcmBytes(data: unknown): Uint8Array | null {
  try {
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    if (data instanceof ArrayBuffer) return new Uint8Array(data).slice();
  } catch {
    return null;
  }
  return null;
}

// 虚拟麦克风：state 是宿主推送的最新状态；开始一段、发送采样、结束、取消原样转发给宿主，参数由宿主收窄。
// 调用过 begin 的组件卸载时发送 vmForget：它排在该组件此前发出的消息之后、重新加载的实例发出的消息之前到达宿主，
// 宿主据此丢弃其排队中的声音。卸载后上述调用不再发出，begin 返回 false
function virtualMicFor(id: string, owner: Owned): VirtualMicService {
  let live = true;
  let used = false;   // 已调用过 begin
  owner.add(() => {
    live = false;
    if (used) post({ t: 'vmForget', component: id });
  });
  return {
    get state() { return micState; },
    watch(fn) {
      const mine = { id, fn };
      micListeners.add(mine);
      return owner.add(() => micListeners.delete(mine));
    },
    // 宿主的回复不是 true(含返回错误)、回复在卸载后才到达的均视为未接受
    begin(clip, mic) {
      if (!live) return Promise.resolve(false);
      used = true;
      return ask(req => ({ t: 'vmBegin', component: id, req, clip, mic })).then(ok => ok === true && live, () => false);
    },
    audio(clip, pcm) {
      if (!live) return;
      const bytes = pcmBytes(pcm);
      if (bytes) post({ t: 'vmAudio', component: id, clip, pcm: bytes });
    },
    end: clip => { if (live) post({ t: 'vmEnd', component: id, clip }); },
    cancel: clip => { if (live) post({ t: 'vmCancel', component: id, clip }); },
  };
}

// 远程服务(使用侧)：本进程订阅了的一个名字。state 是宿主发来的最新状态，provider 是宿主发来的生效提供方的组件 id(没有时 null)，
// watchers 为收到上述两项时调用的回调(id 是登记它的组件)，users 是在用它的组件数
interface RemoteEntry {
  state: unknown;
  provider: string | null;
  watchers: Set<{ id: string; fn: (state: unknown) => void }>;
  users: number;
}
const remotes = new Map<string, RemoteEntry>();

// 远程服务(使用侧)：本进程订阅了全部提供方的一个名字。list 是宿主发来的最新名单，watchers 为名单变化时调用的回调(id 是登记它的组件)，
// users 是在用它的组件数
interface EveryEntry {
  list: readonly RelayProvider[];
  watchers: Set<{ id: string; fn: (list: readonly RelayProvider[]) => void }>;
  users: number;
}
const everies = new Map<string, EveryEntry>();

// 远程服务(提供侧)：本进程里组件的登记
const served = new ServedTable(appInfo, guard);

// 一个组件开始用 name：本进程第一个用它的向宿主订阅
function subscribe(name: string): RemoteEntry {
  let entry = remotes.get(name);
  if (!entry) {
    remotes.set(name, entry = { state: null, provider: null, watchers: new Set(), users: 0 });
    post({ t: 'rvUse', name, on: true });
  }
  entry.users++;
  return entry;
}

// 一个组件不用 name 了：本进程没有别的组件在用时向宿主退订
function unsubscribe(name: string, entry: RemoteEntry): void {
  if (--entry.users > 0) return;
  if (remotes.get(name) === entry) remotes.delete(name);
  post({ t: 'rvUse', name, on: false });
}

// 一个组件开始用 name 的全部提供方：本进程第一个用的向宿主订阅
function subscribeEvery(name: string): EveryEntry {
  let entry = everies.get(name);
  if (!entry) {
    everies.set(name, entry = { list: [], watchers: new Set(), users: 0 });
    post({ t: 'rvEvery', name, on: true });
  }
  entry.users++;
  return entry;
}

// 一个组件不用 name 的全部提供方了：本进程没有别的组件在用时向宿主退订
function unsubscribeEvery(name: string, entry: EveryEntry): void {
  if (--entry.users > 0) return;
  if (everies.get(name) === entry) everies.delete(name);
  post({ t: 'rvEvery', name, on: false });
}

// 一个组件对一个名字的把手：core 是内核，wait 是组件取把手时给的等待时间(毫秒；未指定时为 undefined，宿主按默认时长等待)
interface Held<T> {
  core: T;
  wait: number | undefined;
}

// 取把手时给的等待时间：waitMs 是数时记进把手，别的不动
function keepWait(held: Held<unknown>, options: RemoteOptions | undefined): void {
  const ms: unknown = options?.waitMs;
  if (typeof ms === 'number') held.wait = ms;
}

// 等结果的调用里带的等待时间：把手上没有时不带
const waitOf = (held: Held<unknown>): { wait?: number } => (held.wait === undefined ? {} : { wait: held.wait });

// 组件的 ctx.relay：use 读状态和生效的提供方、发调用(调用附带组件 id，宿主核对后将其记为调用者)；every 读全部提供方的名单、指定组件发调用；
// serve 登记成提供方，可通过把手读取该登记是否生效。同一个组件对同一个名字再 use、every 一次，用的是同一个内核
function relayFor(id: string, owner: Owned): RelayService {
  const mine = new Map<string, Held<RemoteCore>>();   // 这个组件用着的远程服务
  const mineEvery = new Map<string, Held<EveryCore>>();   // 这个组件用着全部提供方的远程服务
  const every = (name: string, options?: RemoteOptions): EveryCore => {
    const had = mineEvery.get(name);
    if (had) {
      keepWait(had, options);
      return had.core;
    }
    const entry = subscribeEvery(name);
    owner.add(() => {
      mineEvery.delete(name);
      unsubscribeEvery(name, entry);
    });
    const held: Held<EveryCore> = {
      wait: undefined,
      core: {
        list: () => entry.list,
        watch(fn) {
          const w = { id, fn };
          entry.watchers.add(w);
          return owner.add(() => entry.watchers.delete(w));
        },
        call: (to, method, args) => ask(req => ({ t: 'rvCall', component: id, req, name, to, method, args, ...waitOf(held) })),
        tell: (to, method, args) => post({ t: 'rvCall', component: id, name, to, method, args }),
      },
    };
    keepWait(held, options);
    mineEvery.set(name, held);
    return held.core;
  };
  const use = (name: string, options?: RemoteOptions): RemoteCore => {
    const had = mine.get(name);
    if (had) {
      keepWait(had, options);
      return had.core;
    }
    const entry = subscribe(name);
    owner.add(() => {
      mine.delete(name);
      unsubscribe(name, entry);
    });
    const held: Held<RemoteCore> = {
      wait: undefined,
      core: {
        state: () => entry.state,
        provider: () => entry.provider,
        watch(fn) {
          const w = { id, fn };
          entry.watchers.add(w);
          return owner.add(() => entry.watchers.delete(w));
        },
        call: (method, args) => ask(req => ({ t: 'rvCall', component: id, req, name, method, args, ...waitOf(held) })),
        tell: (method, args) => post({ t: 'rvCall', component: id, name, method, args }),
      },
    };
    keepWait(held, options);
    mine.set(name, held);
    return held.core;
  };
  const serve = (name: string, impl: Readonly<Record<string, unknown>>): Serving<unknown> => {
    const serving = served.serve(name, id, impl, owner, {
      publish: state => post({ t: 'rvState', component: id, name, state }),
      close: () => post({ t: 'rvClose', component: id, name }),
    });
    post({ t: 'rvServe', component: id, name });
    return serving;
  };
  return relayOver(use, serve, every);
}

const TELL_LOG_MS = 10_000;                       // 不等结果的调用出错，同一个组件的同一个服务最少隔这么久记一行日志(毫秒)
const tellLogged = new Map<string, number>();     // 服务名加组件 id → 上次记这种日志的时间

// 宿主转来的一次远程调用：交给登记了的实现(调用者是第一个参数)；带 req 的把结果或错误回给宿主(错误没有文字时回「出错」)，
// 不带的出错只记日志，TELL_LOG_MS 内同一个组件的同一个服务只记一行
function invoke(m: Extract<ToProcess, { t: 'rvInvoke' }>): void {
  const { req } = m;
  const failed = (e: unknown): void => {
    if (req !== undefined) return post({ t: 'rvResult', req, error: errorText(e) || '出错' });
    const key = `${m.name}\n${m.component}`;
    const now = Date.now();
    const last = tellLogged.get(key);
    if (last !== undefined && Math.abs(now - last) < TELL_LOG_MS) return;
    tellLogged.set(key, now);
    logError(m.component, `${m.name}.${m.method}`, e);
  };
  const impl = served.impl(m.name, m.component);
  const fn = impl && Object.hasOwn(impl, m.method) ? impl[m.method] : undefined;
  if (typeof fn !== 'function') return failed(new Error(impl ? `${m.name} 不存在方法 ${m.method}` : `该组件未提供 ${m.name}`));
  const method = fn as (caller: Caller, ...args: unknown[]) => unknown;
  let result: unknown;
  try {
    result = method.call(impl, m.caller, ...m.args);
  } catch (e) {
    return failed(e);
  }
  Promise.resolve(result)
    .then(value => { if (req !== undefined) post({ t: 'rvResult', req, value }); })
    .catch(failed);
}

// 状态栏项：上报过的组件卸载时去掉
function statusFor(id: string, owner: Owned): StatusService {
  let reported = false;
  return {
    set(item) {
      post({ t: 'status', id, item: item ?? null });
      if (!reported) owner.add(() => post({ t: 'status', id, item: null }));
      reported = true;
    },
  };
}

// 发布过状态的组件：卸载完时发清空
const stated = new Set<string>();

// 组件自己的状态：发给宿主，宿主转给本组件在主窗口和面板页面里的部分；组件卸载之后不再发
function stateFor(id: string, owner: Owned): StateService {
  let live = true;
  owner.add(() => { live = false; });
  return {
    set(value) {
      if (!live) return;
      stated.add(id);
      post({ t: 'state', id, value: value ?? null });
    },
  };
}

let run = '';
let nextToken = 0;
type DiagnosticListener = Parameters<DiagnosticsService['on']>[0];
const listeners = new Map<string, { token: number; fn: DiagnosticListener }>();

// 订阅号隔开同一个组件的不同加载，旧回调不能确认新订阅的记录。
const diagnosticsFor = (id: string, owner: Owned): DiagnosticsService => ({
  run,
  on(fn) {
    if (listeners.has(id)) throw new Error('已订阅诊断记录');
    const token = ++nextToken;
    listeners.set(id, { token, fn });
    post({ t: 'diagnostics', action: 'watch', id, token });
    return owner.add(() => {
      if (listeners.get(id)?.token !== token) return;
      listeners.delete(id);
      post({ t: 'diagnostics', action: 'stop', id, token });
    });
  },
  reset() {
    listeners.delete(id);
    post({ t: 'diagnostics', action: 'reset', id, token: 0 });
  },
});

// 日志：新监听先补发已有的行
const logsFor = (owner: Owned): LogsService => ({
  on(fn) {
    for (const line of logLines) fn(line);
    logListeners.add(fn);
    return owner.add(() => logListeners.delete(fn));
  },
});

function receiveLogs(lines: LogEntry[]): void {
  logLines.push(...lines);
  if (logLines.length > LOG_KEEP) logLines.splice(0, logLines.length - LOG_KEEP);
  for (const line of lines) for (const fn of logListeners) guard('', 'logs', () => fn(line));
}

// 面板页面的一帧没有组件收(没登记帧回调，或页面已经关了)：关闭复制到本进程的句柄(handle，十进制)，关闭完成或失败后调用 release 告诉宿主这一帧用完了。
// 关闭失败时记录一行日志，同一错误仅记录一次
let closeError = '';
function dropFrame(handle: string, release: () => void): void {
  const failed = (e: unknown): void => {
    const text = errorText(e);
    if (text === closeError) return;
    closeError = text;
    logError('', 'panel frame', e);
  };
  try {
    const closing = handles.close(BigInt(handle));
    if (closing instanceof Promise) {
      void closing.catch(failed).then(release);
      return;
    }
  } catch (e) {
    failed(e);
  }
  release();
}

// 本进程开着的一页(面板页面或画布页面)：开它的组件、组件登记的回调、宿主发来的大小和状态
interface FeedEntry {
  owner: string;
  frame: ((f: PanelFrame) => void) | null;
  drop: ((seq: number) => void) | null;
  size: ((width: number, height: number) => void) | null;
  state: ((state: PanelPageState, detail?: string) => void) | null;
  width: number;
  height: number;
  now: PanelPageState;
}

// 开着的页面：本进程里按「开它的组件、页面 id」记(组件 id 里没有换行)；同一组件重复打开同一页面时，宿主的消息均送达后打开的把手
const feeds = new Map<string, FeedEntry>();
const feedKey = (component: string, id: string): string => `${component}\n${id}`;

// 组件 comp 开一页：发 first(pnOpen 或 pnCanvas)，给出这一页的把手和 send(仅在该页面仍由此把手持有时发送的消息)；
// id 是页面 id(面板 id 或画布页面的 id)
function openFeed(comp: string, id: string, owner: Owned, first: FromProcess): { feed: PanelFeed; send(m: FromProcess): void } {
  const key = feedKey(comp, id);
  const s: FeedEntry = { owner: comp, frame: null, drop: null, size: null, state: null, width: 0, height: 0, now: 'loading' };
  feeds.set(key, s);
  post(first);
  // 仅在该页面仍由此把手持有时发送
  const mine = (m: FromProcess): void => { if (feeds.get(key) === s) post(m); };
  // 关掉：linger = 页面留在宿主那里(组件停用时)
  const close = (linger: boolean): void => {
    if (feeds.get(key) !== s) return;
    feeds.delete(key);
    post({ t: 'pnClose', component: comp, id, linger });
  };
  // 组件卸载时释放；主动关闭后从占用资源中移除此项
  const held = owner.hold(() => close(true));
  const feed: PanelFeed = {
    id,
    get width() { return s.width; },
    get height() { return s.height; },
    get state() { return s.now; },
    onFrame: fn => { s.frame = fn; },
    onDrop: fn => { s.drop = fn; },
    onSize: fn => { s.size = fn; },
    onState: fn => { s.state = fn; },
    release: seq => mine({ t: 'pnRelease', component: comp, id, seq }),
    input: event => mine({ t: 'pnInput', component: comp, id, event }),
    setPainting: on => mine({ t: 'pnPaint', component: comp, id, on: on === true }),
    setFrameRate: fps => mine({ t: 'pnFps', component: comp, id, fps }),
    close: () => {
      close(false);
      held.forget();
    },
  };
  return { feed, send: mine };
}

// 组件的 ctx.panels：面板目录，开面板页面(是否允许打开由宿主根据其是否为生效的显示方决定)
const panelsFor = (comp: string, owner: Owned): PanelsHostService => ({
  get list() { return panelList; },
  watch(fn) {
    const mine = { id: comp, fn };
    panelListeners.add(mine);
    return owner.add(() => panelListeners.delete(mine));
  },
  open(target, mode = 'frames') {
    const id = String(target);
    return openFeed(comp, id, owner, { t: 'pnOpen', component: comp, id, mode }).feed;
  },
});

// 组件的 ctx.canvas：开本组件自己的画布页面(入口和宽高、纹理倍数、帧率是否有效由宿主校验)
const canvasFor = (comp: string, owner: Owned): CanvasHostService => ({
  open(target, options) {
    const entry = String(target);
    const { width, height, scale, fps } = options;
    const id = canvasId(comp, entry);
    const { feed, send } = openFeed(comp, id, owner, { t: 'pnCanvas', component: comp, entry, width, height, scale, fps });
    // 保留把手原有成员(宽高、状态为取值函数)，并增加调整宽高的方法
    return Object.assign(feed, { resize: (w: number, h: number): void => send({ t: 'pnResize', component: comp, id, width: w, height: h }) });
  },
});

// 组件的 ctx.xr：原生库在第一次交来段时加载(只加载一次)
let xrNative: ReturnType<typeof loadNative> | null = null;
const xr = new XrHost({
  native: () => (xrNative ??= loadNative()),
  post,
  log: (id, text, level) => post({ t: 'log', id, text, level }),
  guard,
  now: () => performance.now(),
  wall: () => performance.timeOrigin + performance.now(),
  every(ms, fn) {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  delay: ms => new Promise(resolve => setTimeout(resolve, ms)),
});

interface Loaded {
  sig: string;          // 组件条目(含设置、入口文件修改时间)
  fiber: Fiber | null;
  owned: Owned;
}
const loaded = new Map<string, Loaded>();

async function load(c: HostComponent, sig: string): Promise<void> {
  const owned = new Owned();
  const entry: Loaded = { sig, fiber: null, owned };
  loaded.set(c.id, entry);
  const mine = bus.open();
  owned.add(mine.close);
  const log = (text: string, level?: unknown): void => post({ t: 'log', id: c.id, text: String(text), level: level === 'warn' || level === 'error' ? level : 'info' });
  const ctx = root.extend({
    id: c.id,
    config: c.config,
    exposed: c.exposed,
    dataDir,
    appDir,
    log,
    storage: storageOver(call => ask(req => ({ t: 'storage', id: c.id, req, call }))),
    bus: mine.bus,
    status: statusFor(c.id, owned),
    state: stateFor(c.id, owned),
    logs: logsFor(owned),
    diagnostics: diagnosticsFor(c.id, owned),
    panels: panelsFor(c.id, owned),
    canvas: canvasFor(c.id, owned),
    xr: xr.serviceFor(c.id, owned),
    relay: relayFor(c.id, owned),
    app: appFor(c.id, owned),
    virtualMic: virtualMicFor(c.id, owned),
  });
  try {
    // 入口文件变了时换一个地址重新 import(同一地址 import 返回的是缓存)
    const mod = await import(`${pathToFileURL(c.file).href}?t=${c.mtime}`) as { default?: Plugin };
    if (!mod.default) throw new Error('入口没有默认导出');
    const fiber = ctx.plugin(mod.default, c.config);
    entry.fiber = fiber;
    // 插件等待 inject 的服务时此处不等待(服务就绪后插件自行启动)，后续组件正常加载
    await fiber;
    post({ t: 'loaded', id: c.id });
    // 超过等待时限仍在等待服务时，为每个等待中的服务记录一行日志
    const timer = setTimeout(() => {
      for (const name of waitingFor(root, fiber)) log(waitingText(name), 'warn');
    }, WAIT_LOG_MS);
    timer.unref();
    owned.add(() => clearTimeout(timer));
  } catch (e) {
    post({ t: 'loaded', id: c.id, error: errorText(e), stack: stackOf(e) });
  }
}

async function unload(id: string): Promise<void> {
  const entry = loaded.get(id);
  if (!entry) return;
  loaded.delete(id);
  try {
    await entry.fiber?.dispose();
  } catch (e) {
    logError(id, 'unload', e);
  }
  entry.owned.release(fn => guard(id, 'unload', fn));
  if (stated.delete(id)) post({ t: 'state', id, value: null });
}

// 按新的组件列表：卸载有变化和已移除的组件，按列表顺序加载新增和有变化的组件
async function sync(list: readonly HostComponent[]): Promise<void> {
  const next = new Map(list.map(c => [c.id, { c, sig: JSON.stringify(c) }] as const));
  for (const [id, entry] of [...loaded]) if (next.get(id)?.sig !== entry.sig) await unload(id);
  for (const { c, sig } of next.values()) if (!loaded.has(c.id)) await load(c, sig);
}

// 组件列表的改动依次执行
let syncing = Promise.resolve();
function apply(list: readonly HostComponent[]): void {
  syncing = syncing.then(() => sync(list)).catch((e: unknown) => logError('', 'apply', e));
}

port.on('message', ({ data }: { data: ToProcess }) => {
  switch (data.t) {
    case 'load':
      run = data.run;
      appInfo = data.info;
      served.setInfo(data.info);
      panelList = data.panels;
      dataDir = data.dataDir;
      appDir = data.appDir;
      shareModules(data.shared);
      apply(data.components);
      return;
    case 'apply':
      apply(data.components);
      return;
    case 'stop':
      apply([]);
      void syncing.then(() => post({ t: 'stopped' }));
      return;
    case 'bus':
      bus.deliver(data.channel, data.data);
      return;
    case 'diagnostic': {
      const { id, token, event } = data;
      const listener = listeners.get(id);
      if (listener?.token !== token) return;
      const key = event.id;
      guard(id, 'diagnostic', () => listener.fn(event, () => {
        if (listeners.get(id) === listener) post({ t: 'diagnostics', action: 'ack', id, token, event: key });
      }));
      return;
    }
    case 'logs':
      receiveLogs(data.lines);
      return;
    case 'pnList':
      panelList = data.panels;
      for (const l of [...panelListeners]) guard(l.id, 'panel list', () => l.fn(data.panels));
      return;
    case 'pnFrame': {
      const feed = feeds.get(feedKey(data.component, data.id));
      const fn = feed?.frame;
      if (!feed || !fn) return dropFrame(data.handle, () => post({ t: 'pnRelease', component: data.component, id: data.id, seq: data.seq }));
      guard(feed.owner, 'panel frame', () => fn({ seq: data.seq, handle: BigInt(data.handle), width: data.width, height: data.height }));
      return;
    }
    case 'pnDrop': {
      const feed = feeds.get(feedKey(data.component, data.id));
      const fn = feed?.drop;
      if (feed && fn) guard(feed.owner, 'panel frame', () => fn(data.seq));
      return;
    }
    case 'pnSize': {
      const feed = feeds.get(feedKey(data.component, data.id));
      if (!feed) return;
      feed.width = data.width;
      feed.height = data.height;
      const fn = feed.size;
      if (fn) guard(feed.owner, 'panel size', () => fn(data.width, data.height));
      return;
    }
    case 'pnState': {
      const feed = feeds.get(feedKey(data.component, data.id));
      if (!feed) return;
      feed.now = data.state;
      const fn = feed.state;
      if (fn) guard(feed.owner, 'panel state', () => fn(data.state, data.detail));
      return;
    }
    case 'info':
      appInfo = data.info;
      served.setInfo(data.info);
      for (const l of [...appListeners]) guard(l.id, 'app info', () => l.fn(data.info));
      return;
    case 'vmState':
      micState = data.state;
      for (const l of [...micListeners]) guard(l.id, 'virtual mic', () => l.fn(data.state));
      return;
    case 'rvState': {
      const entry = remotes.get(data.name);
      if (!entry) return;
      entry.state = data.state ?? null;
      entry.provider = typeof data.provider === 'string' ? data.provider : null;
      for (const w of [...entry.watchers]) guard(w.id, `relay ${data.name}`, () => w.fn(entry.state));
      return;
    }
    case 'rvList': {
      const entry = everies.get(data.name);
      if (!entry) return;
      entry.list = data.list;
      for (const w of [...entry.watchers]) guard(w.id, `relay ${data.name}`, () => w.fn(entry.list));
      return;
    }
    case 'rvActive':
      served.setActive(data.name, data.component, data.on === true);
      return;
    case 'rvInvoke':
      invoke(data);
      return;
    case 'xrLink':
    case 'xrDown':
    case 'xrFailed':
    case 'xrReleased':
      xr.receive(data);
      return;
    case 'reply': {
      const p = pending.get(data.req);
      pending.delete(data.req);
      if (data.error !== undefined) p?.reject(new Error(data.error || '请求失败'));
      else p?.resolve(data.value);
    }
  }
});

process.on('uncaughtException', e => {
  post({ t: 'exception', id: '', stack: stackOf(e) });
  post({ t: 'log', id: '', text: `component host crashed: ${e.stack ?? e.message}`, level: 'error' });
  process.exit(1);
});
