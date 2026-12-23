// 组件进程的宿主端：启动、组件列表变化时令进程仅重载有变化的组件、崩溃后自动重启(1 分钟内连续崩溃 3 次即停止)；转发应用信息、虚拟麦克风的状态、存储、总线、日志；
// 接收组件上报的状态栏项，转交组件发布的状态(进程退出、组件移出列表时清空)；远程服务、面板页面、VR 运行时的消息、组件的通用请求和虚拟麦克风调用交由宿主对应的部分处理。

import { isFromProcess, type AppInfo, type AppRequest, type FromProcess, type HostComponent, type PanelRequest, type RelayRequest, type ToProcess, type VirtualMicRequest } from '../../shared/host-protocol.ts';
import type { XrRequest } from '../../shared/xr-thread.ts';
import type { HostStatus, Log, LogEntry, PanelInfo, StatusItem, VirtualMicState } from '../../shared/types.ts';
import { parseStatusItem } from '../status.ts';
import { errorText, isObject } from '../../shared/util.ts';
import { throttle, WARN_MS } from '../throttle.ts';
import type { VirtualMicPort } from '../virtual-mic/port.ts';
import type { ComponentStorage } from './storage.ts';
import { exceptionSummary, type Diagnostics } from '../diagnostics.ts';

const RESTART_MS = 1000;          // 进程意外退出后等这么久重启(毫秒)
const CRASH_WINDOW_MS = 60_000;   // 连续崩溃按这段时间内的退出次数算(毫秒)
const CRASH_MAX = 3;              // CRASH_WINDOW_MS 内退出达到此次数即停止，需手动重启
const STOP_MS = 5000;             // 停止进程时等待其组件卸载的最长时间(毫秒)，超过后直接结束进程
// 组件进程的 libuv 线程池的线程数：ctx.xr 等 VR 运行时的事件时各占一条，默认的 4 条不够用时文件读写会被卡住
const THREADPOOL = '8';
const KIND_MAX = 40;              // 警告里写的消息种类最多这么多个字符
export const MALFORMED = '消息格式无效';   // 带请求号但不是消息的值按失败回时的错误

// 起好的一个组件进程里用到的部分
export interface HostProcess {
  readonly pid: number | undefined;
  readonly stdout: HostOutput | null;
  readonly stderr: HostOutput | null;
  on(event: 'message', fn: (m: unknown) => void): unknown;
  on(event: 'exit', fn: (code: number) => void): unknown;
  postMessage(m: ToProcess): void;
  kill(): boolean;
}

// 进程的一路输出
export interface HostOutput {
  on(event: 'data', fn: (chunk: Buffer) => void): unknown;
}

export interface HostDeps {
  // 起一个组件进程：file 是入口，name 是进程名，env 是它的环境变量；输出经管道交回
  fork(file: string, options: { name: string; env: NodeJS.ProcessEnv }): HostProcess;
  setTimer(fn: () => void, ms: number): () => void;   // 过 ms 毫秒调 fn；返回取消函数
  now(): number;                                      // 当前时间(毫秒)
  file: string;            // 组件进程入口(dist/component-host.js)
  name: string;            // 进程名(任务管理器里显示)
  shared: Record<string, string>;   // 组件 import 时解析为宿主提供的模块：名字 → 地址(file://)，如 cordis、koffi
  dataDir: string;         // 数据文件夹
  appDir: string;          // 程序目录(vendor 等随程序带的文件在这里)
  storage: ComponentStorage;
  diagnostics: Diagnostics;
  log: Log;
  bus(channel: string, data: unknown): void;           // 组件进程发出的总线消息 → 页面
  state(id: string, value: unknown): void;             // 组件的状态(null = 清空) → 该组件在主窗口和面板页面里的部分
  changed(): void;                                     // 状态、加载错误变了
  logs(): LogEntry[];                                  // 内存里已有的日志行(进程启动时补发)
  gone(host: ComponentHost): void;                     // 该进程开始停止或已意外退出：其远程服务、面板页面不再有效
  exited(host: ComponentHost): void;                   // 该进程已退出(停止的进程在卸载完组件、退出之后)：其对 VR 运行时的取用不再有效
  panels(m: PanelRequest, host: ComponentHost): void;           // 组件对面板页面、画布页面的操作
  panelList(): PanelInfo[];                                     // 当前的面板目录(进程启动时带给它)
  info(): AppInfo;                                              // 当前的应用信息(进程启动时带给它)
  relay(m: RelayRequest, host: ComponentHost): void;            // 远程服务的消息
  request(m: AppRequest, host: ComponentHost): void;            // 组件要宿主做的事(带 req 的用 host.reply 回)
  xr(m: XrRequest, host: ComponentHost): void;                  // 组件取用、放掉 VR 运行时
  virtualMic: VirtualMicPort;                                   // 组件的虚拟麦克风调用交由核心处理；组件不再在进程中运行时对其调用 forget
  virtualMicState(): VirtualMicState;                           // 当前的虚拟麦克风状态(进程启动时一并发送)
}

export class ComponentHost {
  private readonly deps: HostDeps;
  private proc: HostProcess | null = null;
  private components: HostComponent[] = [];
  private running = new Map<string, string>();   // 进程中运行的组件：id → 交给进程的条目(JSON，进程据此判断是否重新加载)；进程未运行时为空
  private signature = '';
  private crashes: number[] = [];
  private cancelRestart: (() => void) | null = null;   // 取消最近一次排定的重启；从未排定时为 null
  private leaving: Promise<void> | null = null;   // 上一个进程正在停止，退出后完成；没有时为 null
  private readonly fresh: (key: string) => boolean;   // 一种格式不对的消息的警告这一次是否写(限频)
  errors = new Map<string, string>();   // 组件 id → 加载错误
  items = new Map<string, StatusItem>(); // 组件 id → 状态栏项
  status: HostStatus = 'idle';

  constructor(deps: HostDeps) {
    this.deps = deps;
    this.fresh = throttle(WARN_MS, deps.now);
  }

  // 要加载的组件变了(含设置、入口文件修改时间)：进程运行中时交由其仅重载有变化的组件，未运行时启动；无组件时停止
  load(components: HostComponent[]): void {
    const sig = JSON.stringify(components);
    if (sig === this.signature && (this.proc || this.status === 'crashed')) return;
    this.signature = sig;
    this.components = components;
    if (this.proc && components.length) {
      const ids = new Set(components.map(c => c.id));
      for (const id of [...this.errors.keys()]) if (!ids.has(id)) this.errors.delete(id);
      for (const id of [...this.items.keys()]) if (!ids.has(id)) this.items.delete(id);
      this.post({ t: 'apply', components });
      this.setRunning(components);
      this.deps.changed();
      return;
    }
    this.crashes = [];
    this.restart();
  }

  // 启动进程，并停止正在运行的进程；无组件时仅停止。load() 和连续崩溃停下后的手动重启都走这里
  restart(): void {
    this.cancelRestart?.();
    this.end();
    this.errors.clear();
    if (!this.components.length) {
      this.status = 'idle';
      this.deps.changed();
      return;
    }
    this.start();
  }

  // 停止进程，此后不再启动；进程退出后完成
  async stop(): Promise<void> {
    this.cancelRestart?.();
    this.end();
    this.components = [];
    this.signature = '';
    await this.leaving;
  }

  // 有要运行的组件
  get active(): boolean {
    return this.components.length > 0;
  }

  // 没有进程，也没有要运行的组件
  get empty(): boolean {
    return !this.proc && !this.leaving && !this.components.length;
  }

  // 启动进程；上一个进程尚未退出时等待其退出，避免两个进程同时占用相同的资源(SteamVR 连接、模型文件)
  private start(): void {
    const { leaving } = this;
    this.status = 'running';
    if (!leaving) return this.spawn();
    void leaving.then(() => {
      if (!this.proc && !this.leaving && this.components.length) this.spawn();
    });
  }

  // 进程已意外退出或开始停止：清除其上报的状态栏项，其中运行的组件按不再运行处理，通知宿主
  private detach(): void {
    this.proc = null;
    this.items.clear();
    this.setRunning([]);
    this.deps.gone(this);
  }

  // 记录进程按 list 加载的组件。此前运行、不在 list 中的组件：停止其诊断订阅，清空其状态；
  // 不在 list 中或条目有变化(进程将重新加载)的组件，由核心丢弃其排队中的虚拟麦克风声音
  private setRunning(list: readonly HostComponent[]): void {
    const next = new Map(list.map(c => [c.id, JSON.stringify(c)]));
    for (const [id, sig] of this.running) {
      const now = next.get(id);
      if (now === undefined) {
        this.deps.diagnostics.stop(id);
        this.deps.state(id, null);
      }
      if (now !== sig) this.deps.virtualMic.forget(id);
    }
    this.running = next;
  }

  // 停止进程：令其卸载全部组件，卸载完成或超过 STOP_MS 后结束进程。期间仅处理其组件数据、日志、异常消息和 VR 运行时取用的放掉；
  // 进程退出时才通知 exited：组件卸载时仍可使用它取用的 VR 运行时
  private end(): void {
    const p = this.proc;
    if (!p) return;
    this.detach();
    const leaving = new Promise<void>(resolve => {
      let exited = false;
      const cancel = this.deps.setTimer(() => {
        this.deps.log(`component host did not unload in ${STOP_MS / 1000}s, killing it`, 'warn');
        p.kill();
      }, STOP_MS);
      p.on('message', (raw: unknown) => {
        const m = this.read(raw);
        if (m?.t === 'stopped') {
          cancel();
          p.kill();
        } else if (m) this.onLeaving(p, m, exited);
      });
      p.on('exit', () => {
        cancel();
        exited = true;
        this.deps.exited(this);
        resolve();
      });
    });
    this.leaving = leaving;
    void leaving.then(() => { if (this.leaving === leaving) this.leaving = null; });
    p.postMessage({ t: 'stop' } satisfies ToProcess);
  }

  // 进程发来的值按消息的信封收窄(见 isFromProcess)；不是消息的丢弃并写一行警告(同一种 WARN_MS 内一行)
  private read(raw: unknown): FromProcess | null {
    if (isFromProcess(raw)) return raw;
    this.malformed(isObject(raw) && typeof raw['t'] === 'string' ? raw['t'].slice(0, KIND_MAX) : '');
    return null;
  }

  // 丢弃一条种类为 kind(无法得知时为空串)、格式无效的消息：写一行警告(同一种 WARN_MS 内一行)
  private malformed(kind: string): void {
    if (this.fresh(kind)) this.deps.log(`component host sent a malformed message${kind ? ` (${kind})` : ''}`, 'warn');
  }

  // 组件的一行日志：文字不是字符串时丢弃，级别不认识时按 info
  private logged({ component, text, level }: { component: string; text: unknown; level?: unknown }): void {
    if (typeof text !== 'string') return this.malformed('log');
    this.deps.log(text, level === 'warn' || level === 'error' ? level : 'info', component);
  }

  // 一个组件的加载结果：仅接受本进程加载的组件发出的；error 为非空字符串时是加载失败，有值而不是字符串时丢弃
  private loaded({ component, error, stack }: { component: string; error?: unknown; stack?: unknown }): void {
    if (!this.runs(component)) return;
    if (error !== undefined && typeof error !== 'string') return this.malformed('loaded');
    if (error) {
      this.deps.diagnostics.add({ type: 'load-failed', process: 'component', ...this.source(component), ...exceptionSummary(stack) });
      this.errors.set(component, error);
      this.deps.log(`load failed: ${error}`, 'error', component);
    } else this.errors.delete(component);
    this.deps.changed();
  }

  // 组件发出的总线消息：频道不是字符串时丢弃
  private onBus({ channel, data }: { channel: unknown; data: unknown }): void {
    if (typeof channel === 'string') this.deps.bus(channel, data);
    else this.malformed('bus');
  }

  // 正在停止的进程发来的消息；已卸载(不在应用信息里)的组件的数据不再写入。
  // exited 为真表示进程已退出：其取用已失效，迟到的放掉不转交(各进程的取用编号均从 1 起，本宿主随后启动的进程可能有同编号的取用)
  private onLeaving(p: HostProcess, m: FromProcess, exited: boolean): void {
    if (m.t === 'log') this.logged(m);
    else if (m.t === 'exception') this.deps.diagnostics.add({ type: 'error', process: 'component', ...exceptionSummary(m.stack) });
    else if (m.t === 'xrRelease') {
      if (!exited) this.deps.xr(m, this);
    } else if (m.t === 'storage') {
      const installed = this.deps.info().components.some(c => c.id === m.component);
      p.postMessage(installed ? this.stored(m) : { t: 'reply', req: m.req, value: null, error: '组件已卸载' } satisfies ToProcess);
    }
  }

  // 执行一次组件数据的读写，返回给进程的回复
  private stored({ component, req, call }: Extract<FromProcess, { t: 'storage' }>): ToProcess {
    try {
      return { t: 'reply', req, value: this.deps.storage.call(component, call) };
    } catch (e) {
      return { t: 'reply', req, value: null, error: errorText(e) };
    }
  }

  private spawn(): void {
    const p = this.deps.fork(this.deps.file, { name: this.deps.name, env: { ...process.env, UV_THREADPOOL_SIZE: THREADPOOL } });
    this.proc = p;
    this.status = 'running';
    p.stdout?.on('data', (b: Buffer) => this.deps.log(`component host: ${b.toString().trimEnd()}`));
    p.stderr?.on('data', (b: Buffer) => this.deps.log(`component host: ${b.toString().trimEnd()}`, 'warn'));
    p.on('message', (raw: unknown) => {
      if (p !== this.proc) return;
      const m = this.read(raw);
      if (m) return this.onMessage(m);
      // 不是消息但带请求号：按失败回，等结果的一方不至于一直等
      const req = isObject(raw) ? raw['req'] : undefined;
      if (typeof req === 'number' && Number.isSafeInteger(req)) this.reply(req, null, MALFORMED);
    });
    // 意外退出(end() 停止的进程在这之前已经不是 this.proc)
    p.on('exit', code => {
      if (this.proc !== p) return;
      this.detach();
      this.deps.exited(this);
      this.deps.diagnostics.add({
        type: 'crash', process: 'component', reason: 'unexpected-exit', exitCode: code,
        ...this.source(this.components.length === 1 ? this.components[0]?.id : undefined),
      });
      const now = this.deps.now();
      this.crashes = [...this.crashes.filter(t => now - t < CRASH_WINDOW_MS), now];
      if (this.crashes.length >= CRASH_MAX) {
        this.status = 'crashed';
        this.deps.log(`component host exited ${CRASH_MAX} times in a minute, not restarting`, 'error');
      } else {
        this.status = 'restarting';
        this.deps.log(`component host exited (${code}), restarting in ${RESTART_MS / 1000}s`, 'warn');
        this.cancelRestart = this.deps.setTimer(() => this.spawn(), RESTART_MS);
      }
      this.deps.changed();
    });
    this.post({
      t: 'load', components: this.components, info: this.deps.info(), panels: this.deps.panelList(), run: this.deps.diagnostics.run,
      shared: this.deps.shared, dataDir: this.deps.dataDir, appDir: this.deps.appDir,
    });
    this.setRunning(this.components);
    this.post({ t: 'vmState', state: this.deps.virtualMicState() });
    this.post({ t: 'logs', lines: this.deps.logs() });
  }

  // 组件进程的 pid(没在跑时 undefined)
  get pid(): number | undefined {
    return this.proc?.pid;
  }

  // 这个进程要加载的组件里有这个 id
  runs(id: string): boolean {
    return this.components.some(c => c.id === id);
  }

  // 发送给组件进程(进程未运行时丢弃)
  post(m: ToProcess): void {
    this.proc?.postMessage(m);
  }

  // 回复组件进程带 req 的请求；error 有值时按失败回
  reply(req: number, value: unknown, error?: string): void {
    this.post(error === undefined ? { t: 'reply', req, value } : { t: 'reply', req, value: null, error });
  }

  private source(id: string | undefined): { component?: string; componentVersion?: string } {
    if (!id || !this.runs(id)) return {};
    const version = this.deps.info().components.find(c => c.id === id)?.manifest.version;
    return version ? { component: id, componentVersion: version } : { component: id };
  }

  private onMessage(m: FromProcess): void {
    switch (m.t) {
      case 'diagnostics': {
        const { component, token, action, event } = m;
        if (!this.runs(component) || !Number.isSafeInteger(token)) return;
        const book = this.deps.diagnostics;
        if (action === 'watch') book.watch(component, token, entry => this.post({ t: 'diagnostic', component, token, event: entry }));
        if (action === 'ack' && typeof event === 'string') book.ack(component, token, event);
        if (action === 'stop') book.stop(component, token);
        if (action === 'reset') book.reset(component);
        return;
      }
      case 'exception':
        this.deps.diagnostics.add({ type: 'error', process: 'component', ...this.source(m.component), ...exceptionSummary(m.stack) });
        return;
      case 'loaded': return this.loaded(m);
      case 'storage': return this.post(this.stored(m));
      case 'stopped': return;   // 仅正在停止的进程会发，由 end() 处理
      case 'bus': return this.onBus(m);
      case 'log': return this.logged(m);
      case 'status': {
        if (!this.runs(m.component)) return;
        const item = parseStatusItem(m.item);
        if (item) this.items.set(m.component, item);
        else this.items.delete(m.component);
        return;
      }
      // 只收这个进程正在运行的组件发的；已移出列表的组件卸载时发的清空也不收(移出时已清空)
      case 'state':
        if (this.runs(m.component)) this.deps.state(m.component, m.value ?? null);
        return;
      case 'pnOpen': case 'pnCanvas': case 'pnClose': case 'pnRelease': case 'pnInput': case 'pnPaint': case 'pnFps': case 'pnResize':
        return this.deps.panels(m, this);
      case 'rvServe': case 'rvClose': case 'rvState': case 'rvUse': case 'rvEvery': case 'rvCall': case 'rvResult':
        return this.deps.relay(m, this);
      case 'setOn': case 'clipRead': case 'clipWrite':
        return this.deps.request(m, this);
      case 'xrAcquire': case 'xrRelease':
        return this.deps.xr(m, this);
      case 'vmBegin': case 'vmAudio': case 'vmEnd': case 'vmCancel': case 'vmForget':
        return this.micCall(m);
    }
  }

  // 组件的虚拟麦克风调用交由核心处理：仅接受本进程加载的组件发出的调用；vmBegin 返回核心给出的结果，不接受的组件返回 false。
  // vmForget 表示组件已在进程中卸载：重新加载时宿主交出新列表之后、旧实例卸载之前接受的段由它丢弃
  private micCall(m: VirtualMicRequest): void {
    const port = this.deps.virtualMic;
    if (m.t === 'vmBegin') return this.reply(m.req, this.runs(m.component) && port.begin(m.component, m.clip, m.mic));
    if (!this.runs(m.component)) return;
    switch (m.t) {
      case 'vmAudio': return port.audio(m.component, m.clip, m.pcm);
      case 'vmEnd': return port.end(m.component, m.clip);
      case 'vmCancel': return port.cancel(m.component, m.clip);
      case 'vmForget': return port.forget(m.component);
    }
  }

  // 应用信息变了
  info(info: AppInfo): void {
    this.post({ t: 'info', info });
  }

  // 虚拟麦克风的状态发生变化
  virtualMicState(state: VirtualMicState): void {
    this.post({ t: 'vmState', state });
  }

  // 面板目录变了
  panels(list: PanelInfo[]): void {
    this.post({ t: 'pnList', panels: list });
  }

  // 新的日志行
  logs(lines: LogEntry[]): void {
    this.post({ t: 'logs', lines });
  }

  bus(channel: string, data: unknown): void {
    this.post({ t: 'bus', channel, data });
  }
}
