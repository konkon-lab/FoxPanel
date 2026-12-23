// 组件进程(utilityProcess)：全部主进程组件在此运行，Cordis 根上下文 + 宿主服务；和宿主之间用 parentPort 传消息。
// 组件列表变化时仅卸载、加载、重载有变化的组件(设置或入口文件变化即视为变化)，其他组件保持不变。
// 这里装配各项服务、加载和卸载组件、分发宿主发来的消息；远程服务、面板页面和画布页面、虚拟麦克风、诊断记录、VR 运行时各在自己的文件里。

import { Context, type Fiber } from 'cordis';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { AppService, LogEntry, LogsService, StateService, StatusService } from '@konkon-lab/foxpanel-sdk';
import { createBus, importPlugin, storageOver, WAIT_LOG_MS, waitingFor, waitingText } from '../shared/component-services.ts';
import { signatureOf, type AppInfo, type FromProcess, type HostComponent, type ToProcess } from '../shared/host-protocol.ts';
import { LOG_KEEP } from '../shared/types.ts';
import { errorText } from '../shared/util.ts';
import { diagnosticsPart } from './diagnostics.ts';
import { createLink, stackOf } from './link.ts';
import { Owned } from './owned.ts';
import { pagesPart } from './pages.ts';
import { relayPart } from './relay.ts';
import { micPart } from './virtual-mic.ts';
import { loadNative, XrHost } from './xr.ts';

const port = process.parentPort;
const post = (m: FromProcess): void => port.postMessage(m);
const link = createLink(post);
const { ask, guard, logError } = link;

let appInfo: AppInfo = { version: '', packaged: false, locale: 'zh-Hans', components: [] };   // 宿主推来的应用信息(load 消息到之前是空的)
const appListeners = new Set<{ id: string; fn: (info: AppInfo) => void }>();   // 应用信息变化时调用的回调，id 为登记该回调的组件
let dataDir = '';
let appDir = '';
let run = '';   // 本次应用运行的标识
const logLines: LogEntry[] = [];   // 宿主转发的日志行(最近 LOG_KEEP 行)，保留以补发给新的监听者
const logListeners = new Set<(line: LogEntry) => void>();

const root = new Context();

// 总线：本进程的组件之间直接送达，同时经宿主转给别的进程和页面
const bus = createBus(
  (channel, data) => post({ t: 'bus', channel, data }),
  (channel, e) => logError('', `bus ${channel}`, e),
);

const relay = relayPart(link, appInfo);
const pages = pagesPart(link);
const mic = micPart(link);
const diagnostics = diagnosticsPart(link);

// 组件的 ctx.xr：原生库在第一次交来段时加载(只加载一次)
let xrNative: ReturnType<typeof loadNative> | null = null;
const xr = new XrHost({
  native: () => (xrNative ??= loadNative()),
  post,
  log: (id, text, level) => post({ t: 'log', component: id, text, level }),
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

// 状态栏项：上报过的组件卸载时去掉
function statusFor(id: string, owner: Owned): StatusService {
  let reported = false;
  return {
    set(item) {
      post({ t: 'status', component: id, item: item ?? null });
      if (!reported) owner.add(() => post({ t: 'status', component: id, item: null }));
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
      post({ t: 'state', component: id, value: value ?? null });
    },
  };
}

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

interface Loaded {
  sig: string;          // 组件条目的签名(signatureOf)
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
  const log = (text: string, level?: unknown): void => post({ t: 'log', component: c.id, text: String(text), level: level === 'warn' || level === 'error' ? level : 'info' });
  const ctx = root.extend({
    id: c.id,
    config: c.config,
    exposed: c.exposed,
    dataDir,
    appDir,
    log,
    storage: storageOver(call => ask(req => ({ t: 'storage', component: c.id, req, call }))),
    bus: mine.bus,
    status: statusFor(c.id, owned),
    state: stateFor(c.id, owned),
    logs: logsFor(owned),
    diagnostics: diagnostics.serviceFor(c.id, owned, run),
    panels: pages.panelsFor(c.id, owned),
    canvas: pages.canvasFor(c.id, owned),
    xr: xr.serviceFor(c.id, owned),
    relay: relay.serviceFor(c.id, owned),
    app: appFor(c.id, owned),
    virtualMic: mic.serviceFor(c.id, owned),
  });
  try {
    // 入口文件变了时换一个地址重新 import(同一地址 import 返回的是缓存)
    const fiber = ctx.plugin(await importPlugin(`${pathToFileURL(c.file).href}?t=${c.mtime}`), c.config);
    entry.fiber = fiber;
    // 插件等待 inject 的服务时此处不等待(服务就绪后插件自行启动)，后续组件正常加载
    await fiber;
    post({ t: 'loaded', component: c.id });
    // 超过等待时限仍在等待服务时，为每个等待中的服务记录一行日志
    const timer = setTimeout(() => {
      for (const name of waitingFor(root, fiber)) log(waitingText(name), 'warn');
    }, WAIT_LOG_MS);
    timer.unref();
    owned.add(() => clearTimeout(timer));
  } catch (e) {
    post({ t: 'loaded', component: c.id, error: errorText(e), stack: stackOf(e) });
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
  if (stated.delete(id)) post({ t: 'state', component: id, value: null });
}

// 按新的组件列表：卸载有变化和已移除的组件，按列表顺序加载新增和有变化的组件
async function sync(list: readonly HostComponent[]): Promise<void> {
  const next = new Map(list.map(c => [c.id, { c, sig: signatureOf(c) }] as const));
  for (const [id, entry] of [...loaded]) if (next.get(id)?.sig !== entry.sig) await unload(id);
  for (const { c, sig } of next.values()) if (!loaded.has(c.id)) await load(c, sig);
}

// 组件列表的改动依次执行
let syncing = Promise.resolve();
function apply(list: readonly HostComponent[]): void {
  syncing = syncing.then(() => sync(list)).catch((e: unknown) => logError('', 'apply', e));
}

// 应用信息变了：提供方的把手随之重算，告诉登记了的回调(notify 为假时不告诉)
function setInfo(info: AppInfo, notify: boolean): void {
  appInfo = info;
  relay.setInfo(info);
  if (notify) for (const l of [...appListeners]) guard(l.id, 'app info', () => l.fn(info));
}

port.on('message', ({ data }: { data: ToProcess }) => {
  switch (data.t) {
    case 'load':
      run = data.run;
      setInfo(data.info, false);
      pages.listed(data.panels, false);
      dataDir = data.dataDir;
      appDir = data.appDir;
      shareModules(data.shared);
      return apply(data.components);
    case 'apply': return apply(data.components);
    case 'stop':
      apply([]);
      void syncing.then(() => post({ t: 'stopped' }));
      return;
    case 'bus': return bus.deliver(data.channel, data.data);
    case 'diagnostic': return diagnostics.receive(data.component, data.token, data.event);
    case 'logs': return receiveLogs(data.lines);
    case 'pnList': return pages.listed(data.panels, true);
    case 'pnFrame': case 'pnDrop': case 'pnSize': case 'pnState': return pages.receive(data);
    case 'info': return setInfo(data.info, true);
    case 'vmState': return mic.receive(data.state);
    case 'rvState': return relay.state(data.name, data.state, data.provider);
    case 'rvList': return relay.list(data.name, data.list);
    case 'rvActive': return relay.active(data.name, data.component, data.on === true);
    case 'rvInvoke': return relay.invoke(data);
    case 'xrLink': case 'xrDown': case 'xrFailed': case 'xrReleased': return xr.receive(data);
    case 'reply': return link.reply(data.req, data.value, data.error);
    default: data satisfies never;
  }
});

process.on('uncaughtException', e => {
  post({ t: 'exception', component: '', stack: stackOf(e) });
  post({ t: 'log', component: '', text: `component host crashed: ${e.stack ?? e.message}`, level: 'error' });
  process.exit(1);
});
