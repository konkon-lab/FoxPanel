// VR 运行时在主线程一侧的适配：第一个组件取用时起运行时的工作线程，经专用的 MessagePort 交给它开始时要的东西；
// 组件进程的取用、放掉核对后带上进程的 pid 和创建时间转给它，它复制好的段和事件转回对应的进程；组件进程退出时告诉它。
// 线程意外退出时立刻让面板页面停止交帧、释放没回执的帧，告诉取用着的组件(xrDown)，隔 RESTART_MS 重起并为它们重新取用；
// CRASH_WINDOW_MS 内退出 CRASH_MAX 次就停下，由状态栏的一项手动重启。停下期间取用照常记下，重启时为它们重新取用。
// 这里不导入 electron。

import { MessageChannel, Worker } from 'node:worker_threads';
import type { XrOptions, XrSpace } from '@konkon-lab/foxpanel-sdk';
import type { ToProcess } from '../shared/host-protocol.ts';
import type { Log } from '../shared/types.ts';
import { errorText, isObject } from '../shared/util.ts';
import { SPACES } from '../shared/xr-codes.ts';
import type { FromRuntime, ToRuntime, XrFragment, XrRequest, XrStart, XrWanted } from '../shared/xr-thread.ts';

export const APP_KEY = 'yanuo.foxpanel';   // SteamVR 里的应用键
export const RESTART_MS = 5000;            // 线程意外退出后等这么久重起(毫秒)
export const CRASH_WINDOW_MS = 60_000;     // 连续退出按这段时间内的次数算(毫秒)
export const CRASH_MAX = 3;                // CRASH_WINDOW_MS 内退出达到此次数即停下，要手动重启
export const STOP_MS = 3000;               // 退出程序时等线程收尾的最长时间(毫秒)，超过后直接终止
const LOG_PREFIX = 'vr: ';                 // 运行时的日志行的前缀

// 运行时的工作线程里用到的部分
export interface XrWorker {
  on(event: 'exit', fn: (code: number) => void): unknown;
  on(event: 'error', fn: (e: unknown) => void): unknown;
  terminate(): Promise<number>;
}

// 和工作线程之间的专用端口里用到的部分
export interface XrPort {
  postMessage(m: ToRuntime): void;
  on(event: 'message', fn: (m: unknown) => void): unknown;
  close(): void;
}

// 起好的一个工作线程和它的端口
export interface XrLink {
  worker: XrWorker;
  port: XrPort;
}

// 组件进程里用到的部分
export interface XrHost {
  readonly pid: number | undefined;   // 进程未运行时为 undefined
  post(m: ToProcess): void;
  runs(id: string): boolean;          // 这个进程里有这个组件
}

export interface XrThreadDeps {
  spawn(): XrLink;                                  // 起工作线程；起不了时抛出异常
  start(): Omit<XrStart, 'fragments'>;              // 线程开始时要的(每次起线程时取)
  created(pid: number): string | null;              // 进程的创建时间(FILETIME，十进制)；打不开这个进程时为 null
  wanted(pages: XrWanted[]): void;                  // 运行时要哪些页面的帧(整份)
  release(id: string, seq: number): void;           // 运行时用完了一页的一帧
  lost(): void;                                     // 线程没了：停止交帧，释放全部没回执的帧
  changed(): void;                                  // 停下没有(halted)变了
  setTimer(fn: () => void, ms: number): () => void; // 过 ms 毫秒调 fn；返回取消函数
  now(): number;                                    // 当前时间(毫秒)
  log: Log;
}

// 一个组件的取用
interface Lease {
  host: XrHost;
  lease: number;          // 取用编号
  pid: number;
  created: string;
  options: XrOptions;
}

// 用 node:worker_threads 起工作线程：file 是 dist/xr-worker.js；端口的另一头经 workerData.port 交给线程
export function spawnWorker(file: string): XrLink {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(file, { workerData: { port: port2 }, transferList: [port2] });
  return { worker, port: port1 };
}

// 组件取用时给的选项(进程消息)收窄：spaces 是 SPACES 里的空间名(去重)，frames、eyes 是布尔；有一项不合格时为 null
export function readOptions(raw: unknown): XrOptions | null {
  if (!isObject(raw)) return null;
  const { spaces, frames, eyes } = raw;
  const options: { spaces?: readonly XrSpace[]; frames?: boolean; eyes?: boolean } = {};
  if (spaces !== undefined) {
    if (!Array.isArray(spaces)) return null;
    const list = SPACES.filter(s => spaces.includes(s));
    if (list.length !== new Set(spaces).size) return null;
    options.spaces = list;
  }
  for (const [key, value] of [['frames', frames], ['eyes', eyes]] as const) {
    if (value === undefined) continue;
    if (typeof value !== 'boolean') return null;
    options[key] = value;
  }
  return options;
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isSeq = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

// 工作线程发来的消息收窄；格式不对时为 null
export function readFromRuntime(raw: unknown): FromRuntime | null {
  if (!isObject(raw)) return null;
  const { component, lease, reason, mapping, event, size, pages, id, seq, text, level, connected, headset } = raw;
  switch (raw['t']) {
    case 'linked':
      return isText(component) && isSeq(lease) && isText(mapping) && isText(event) && isSeq(size)
        ? { t: 'linked', component, lease, mapping, event, size } : null;
    case 'failed': return isText(component) && isSeq(lease) && isText(reason) ? { t: 'failed', component, lease, reason } : null;
    case 'released': return isText(component) && isSeq(lease) ? { t: 'released', component, lease } : null;
    case 'wanted':
      if (!Array.isArray(pages)) return null;
      return { t: 'wanted', pages: pages.flatMap((p: unknown) => (isObject(p) && isText(p['component']) && isText(p['id']) ? [{ component: p['component'], id: p['id'] }] : [])) };
    case 'release': return isText(id) && isSeq(seq) ? { t: 'release', id, seq } : null;
    case 'log':
      if (!isText(text) || (level !== 'info' && level !== 'warn' && level !== 'error')) return null;
      return isText(component) ? { t: 'log', text, level, component } : { t: 'log', text, level };
    case 'state': return typeof connected === 'boolean' && isText(headset) ? { t: 'state', connected, headset } : null;
    case 'stopped': return { t: 'stopped' };
    default: return null;
  }
}

export class XrThread {
  private readonly deps: XrThreadDeps;
  private link: XrLink | null = null;
  private readonly leases = new Map<string, Lease>();   // 组件 id → 它现在的取用
  private readonly hosts = new Map<string, XrHost>();   // 组件 id → 它最近一次取用所在的进程(交回已放掉的取用的句柄用)
  // 「组件 id 取用编号」→ 让运行时放掉了、等它回话的一次取用和它所在的进程
  private readonly releasing = new Map<string, { host: XrHost; component: string; lease: number }>();
  private fragmentList: XrFragment[] = [];
  private fragmentSig = '[]';
  private crashes: number[] = [];
  private cancelRestart: (() => void) | null = null;
  private stopping: Promise<void> | null = null;
  private ended = false;          // 程序在退出，不再起线程
  halted = false;                 // 连续退出后停下了，等手动重启
  connected = false;              // 运行时连着 SteamVR
  headset = '';                   // 头显型号；不知道时为空串

  constructor(deps: XrThreadDeps) {
    this.deps = deps;
  }

  // 组件进程发来的取用、放掉。取用的组件要在这个进程里，新的取用替掉这个组件之前的取用；
  // 放掉只核对是否为这个进程的当前取用：组件已移出进程的组件列表(卸载中、进程在停止)时仍处理。
  // 取用的选项不合格、进程打不开时回 xrFailed，这次取用不记；运行时停下了时照常记下，手动重启时为它取用
  message(m: XrRequest, host: XrHost): void {
    const { component, lease } = m as { component: unknown; lease: unknown };
    if (typeof component !== 'string' || !isSeq(lease)) return;
    if (m.t === 'xrRelease') return this.release(component, lease, host);
    if (!host.runs(component)) return;
    this.hosts.set(component, host);
    const old = this.leases.get(component);
    if (old) {
      this.leases.delete(component);
      this.dismiss(component, old.lease, old.host);
    }
    const fail = (reason: string): void => host.post({ t: 'xrFailed', component, lease, reason });
    const options = readOptions((m as { options: unknown }).options);
    if (!options) return fail('bad options');
    const pid = host.pid;
    const created = pid === undefined ? null : this.deps.created(pid);
    if (pid === undefined || created === null) return fail('cannot open the process');
    this.leases.set(component, { host, lease, pid, created, options });
    // 起线程时会为全部取用着的组件各取用一次
    if (this.link) this.send({ t: 'acquire', component, lease, pid, created, options });
    else if (!this.cancelRestart && !this.halted) this.spawn();
  }

  // 组件放掉；不是这个进程的、不是当前的取用时不做
  private release(component: string, lease: number, host: XrHost): void {
    const had = this.leases.get(component);
    if (had?.host !== host || had.lease !== lease) return;
    this.leases.delete(component);
    this.dismiss(component, lease, host);
  }

  // 让运行时放掉一次取用，记下等它回话的进程：运行时回 released 或线程退出时给这个进程发 xrReleased；线程没在跑时直接发
  private dismiss(component: string, lease: number, host: XrHost): void {
    if (!this.link) return host.post({ t: 'xrReleased', component, lease });
    this.releasing.set(`${component} ${lease}`, { host, component, lease });
    this.send({ t: 'release', component, lease });
  }

  // 一次放掉有了着落(运行时回话了，或线程退出了)：告诉等着的进程
  private released(key: string): void {
    const waiting = this.releasing.get(key);
    if (!waiting) return;
    this.releasing.delete(key);
    waiting.host.post({ t: 'xrReleased', component: waiting.component, lease: waiting.lease });
  }

  // 一个组件进程退出了：它尚未放掉的取用均不再有效，告诉运行时这个进程退出了(left)
  hostExited(host: XrHost): void {
    const pids = new Set<number>();
    for (const [component, lease] of this.leases) {
      if (lease.host !== host) continue;
      this.leases.delete(component);
      pids.add(lease.pid);
    }
    for (const [component, h] of this.hosts) if (h === host) this.hosts.delete(component);
    for (const [key, waiting] of this.releasing) if (waiting.host === host) this.releasing.delete(key);
    for (const pid of pids) this.send({ t: 'left', pid });
  }

  // 装着的组件里的动作声明；变了才交给运行时
  fragments(list: readonly XrFragment[]): void {
    const sig = JSON.stringify(list);
    if (sig === this.fragmentSig) return;
    this.fragmentSig = sig;
    this.fragmentList = [...list];
    this.send({ t: 'fragments', fragments: this.fragmentList });
  }

  // 发给工作线程；线程没在跑时丢弃
  send(m: ToRuntime): void {
    this.link?.port.postMessage(m);
  }

  // 手动重启停下的运行时：有取用着的组件时马上起线程、为它们重新取用；没有时等第一个组件取用
  restart(): void {
    if (!this.halted || this.ended) return;
    this.halted = false;
    this.crashes = [];
    this.deps.changed();
    if (this.leases.size && !this.link && !this.cancelRestart) this.spawn();
  }

  // 退出程序：让线程收尾后退出，最多等 STOP_MS，超过后终止它
  stop(): Promise<void> {
    this.ended = true;
    this.cancelRestart?.();
    this.cancelRestart = null;
    const link = this.link;
    if (!link) return Promise.resolve();
    this.stopping ??= new Promise<void>(resolve => {
      const cancel = this.deps.setTimer(() => {
        this.deps.log(`${LOG_PREFIX}runtime thread did not stop in ${STOP_MS / 1000}s, terminating it`, 'warn');
        void link.worker.terminate();
      }, STOP_MS);
      link.worker.on('exit', () => {
        cancel();
        resolve();
      });
      link.port.postMessage({ t: 'stop' });
    });
    return this.stopping;
  }

  // 起工作线程，交给它开始时要的东西，再为取用着的组件各取用一次
  private spawn(): void {
    let link: XrLink;
    try {
      link = this.deps.spawn();
    } catch (e) {
      this.deps.log(`${LOG_PREFIX}cannot start the runtime thread: ${errorText(e)}`, 'error');
      return this.exited(null, 1);
    }
    this.link = link;
    link.port.on('message', raw => {
      if (this.link !== link) return;
      const m = readFromRuntime(raw);
      if (m) this.onMessage(m);
      else this.deps.log(`${LOG_PREFIX}bad message from the runtime thread`, 'warn');
    });
    link.worker.on('error', e => this.deps.log(`${LOG_PREFIX}runtime thread error: ${errorText(e)}`, 'error'));
    link.worker.on('exit', code => this.exited(link, code));
    link.port.postMessage({ t: 'start', start: { ...this.deps.start(), fragments: this.fragmentList } });
    for (const [component, { lease, pid, created, options }] of this.leases) link.port.postMessage({ t: 'acquire', component, lease, pid, created, options });
  }

  // 线程退出了(link 为 null 表示没起来)：释放它没回执的帧；不是退出程序时告诉取用着的组件(xrDown)，按连续退出的次数重起或停下。
  // 停下时取用照旧记着，手动重启时为它们重新取用
  private exited(link: XrLink | null, code: number): void {
    if (link) {
      if (this.link !== link) return;
      this.link = null;
      link.port.close();
      this.connected = false;
      this.headset = '';
      this.deps.lost();
      for (const key of [...this.releasing.keys()]) this.released(key);
    }
    if (this.ended) return;
    if (link) for (const [component, { host, lease }] of this.leases) host.post({ t: 'xrDown', component, lease });
    this.deps.log(`${LOG_PREFIX}runtime thread exited (${code})`, 'error');
    const now = this.deps.now();
    this.crashes = [...this.crashes.filter(t => now - t < CRASH_WINDOW_MS), now];
    if (this.crashes.length >= CRASH_MAX) {
      this.halted = true;
      this.deps.log(`${LOG_PREFIX}runtime thread exited ${CRASH_MAX} times in a minute, not restarting`, 'error');
      this.deps.changed();
      return;
    }
    this.cancelRestart?.();
    this.cancelRestart = this.deps.setTimer(() => {
      this.cancelRestart = null;
      if (!this.link && !this.halted && !this.ended && this.leases.size) this.spawn();
    }, RESTART_MS);
  }

  private onMessage(m: FromRuntime): void {
    switch (m.t) {
      // 句柄已复制进组件的进程：交给它(已放掉的取用也交，由组件关掉句柄)
      case 'linked': {
        const lease = this.leases.get(m.component);
        const host = lease?.lease === m.lease ? lease.host : this.hosts.get(m.component);
        host?.post({ ...m, t: 'xrLink' });
        return;
      }
      case 'failed': {
        const lease = this.leases.get(m.component);
        if (lease?.lease !== m.lease) return;
        this.leases.delete(m.component);
        lease.host.post({ t: 'xrFailed', component: m.component, lease: m.lease, reason: m.reason });
        return;
      }
      case 'released': return this.released(`${m.component} ${m.lease}`);
      case 'wanted': return this.deps.wanted(m.pages);
      case 'release': return this.deps.release(m.id, m.seq);
      case 'log': return this.deps.log(`${LOG_PREFIX}${m.text}`, m.level, m.component ?? '');
      case 'state':
        this.connected = m.connected;
        this.headset = m.headset;
        return;
      case 'stopped': return;   // 线程收尾完了，随后退出
    }
  }
}
