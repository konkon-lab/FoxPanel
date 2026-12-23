// 组件进程(utilityProcess)：全部主进程组件在此运行，Cordis 根上下文 + 宿主服务；和宿主之间用 parentPort 传消息。
// 组件列表变化时仅卸载、加载、重载有变化的组件(设置或入口文件变化即视为变化)，其他组件保持不变。
// 这里装配各项服务、加载和卸载组件、分发宿主发来的消息；组件的各项服务各在自己的文件里。

import { Context, type Fiber } from 'cordis';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createBus, importPlugin, storageOver, WAIT_LOG_MS, waitingFor, waitingText } from '../shared/component-services.ts';
import { signatureOf, type FromProcess, type HostComponent, type ToProcess } from '../shared/host-protocol.ts';
import type { AppInfo } from '../shared/public/main.ts';
import { errorText } from '../shared/util.ts';
import { appPart } from './app.ts';
import { diagnosticsPart } from './diagnostics.ts';
import { createLink, stackOf } from './link.ts';
import { logsPart } from './logs.ts';
import { Owned } from './owned.ts';
import { pagesPart } from './pages.ts';
import { relayPart } from './relay.ts';
import { statePart } from './state.ts';
import { micPart } from './virtual-mic.ts';
import { loadNative, XrHost } from './xr.ts';

const port = process.parentPort;
const post = (m: FromProcess): void => port.postMessage(m);
const link = createLink(post);
const { ask, guard, logError } = link;

let dataDir = '';
let appDir = '';
let run = '';   // 本次应用运行的标识

const root = new Context();

// 总线：本进程的组件之间直接送达，同时经宿主转给别的进程和页面
const bus = createBus(
  (channel, data) => post({ t: 'bus', channel, data }),
  (channel, e) => logError('', `bus ${channel}`, e),
);

const app = appPart(link);
const relay = relayPart(link, app.info, () => Date.now());
const pages = pagesPart(link);
const mic = micPart(link);
const diagnostics = diagnosticsPart(link);
const logs = logsPart(link);
const state = statePart(link);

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
    status: state.statusFor(c.id, owned),
    state: state.stateFor(c.id, owned),
    logs: logs.serviceFor(owned),
    diagnostics: diagnostics.serviceFor(c.id, owned, run),
    panels: pages.panelsFor(c.id, owned),
    canvas: pages.canvasFor(c.id, owned),
    xr: xr.serviceFor(c.id, owned),
    relay: relay.serviceFor(c.id, owned),
    app: app.serviceFor(c.id, owned),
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
  state.unloaded(id);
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

// 应用信息变了：先记录新的一份，再重算提供方的把手(其间调用的回调读到的已是新的一份)，最后告诉登记了的回调(此时把手已重算)
function setInfo(info: AppInfo): void {
  app.set(info);
  relay.setInfo(info);
  app.notify();
}

port.on('message', ({ data }: { data: ToProcess }) => {
  switch (data.t) {
    case 'load':
      run = data.run;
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
    case 'logs': return logs.receive(data.lines);
    case 'pnList': return pages.listed(data.panels);
    case 'pnFrame': case 'pnDrop': case 'pnSize': case 'pnState': return pages.receive(data);
    case 'info': return setInfo(data.info);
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
