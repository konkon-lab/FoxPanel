// 组件进程的宿主端：启动、组件列表变了时令进程仅重载有变化的组件、崩溃后自动重启(1 分钟内连续崩溃 3 次即停止)；转发应用信息、虚拟麦克风的状态、存储、总线、日志；
// 接收组件上报的状态栏项，转交组件发布的状态(进程退出、组件移出列表时清空)；远程服务、面板页面、VR 运行时的消息、组件的通用请求和虚拟麦克风调用交给宿主对应的部分。

import { utilityProcess, type UtilityProcess } from 'electron';
import type { AppInfo, AppRequest, FromProcess, HostComponent, PanelRequest, RelayRequest, ToProcess, VirtualMicRequest } from '../../shared/host-protocol.ts';
import type { XrRequest } from '../../shared/xr-thread.ts';
import type { HostStatus, Log, LogEntry, PanelInfo, StatusItem, VirtualMicState } from '../../shared/types.ts';
import { parseStatusItem } from '../../shared/status.ts';
import { errorText } from '../../shared/util.ts';
import type { VirtualMicPort } from '../virtual-mic/port.ts';
import type { ComponentStorage } from './storage.ts';
import { exceptionSummary, type Diagnostics } from '../diagnostics.ts';

const RESTART_MS = 1000;          // 进程意外退出后等这么久重启(毫秒)
const CRASH_WINDOW_MS = 60_000;   // 连续崩溃按这段时间内的退出次数算(毫秒)
const CRASH_MAX = 3;              // CRASH_WINDOW_MS 内退出达到此次数即停止，需手动重启
const STOP_MS = 5000;             // 停止进程时等待其组件卸载的最长时间(毫秒)，超过后直接结束进程
// 组件进程的 libuv 线程池的线程数：ctx.xr 等 VR 运行时的事件时各占一条，默认的 4 条不够用时文件读写会被卡住
const THREADPOOL = '8';

export interface HostDeps {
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
  gone(host: ComponentHost): void;                     // 该进程已停止或退出
  panels(m: PanelRequest, host: ComponentHost): void;           // 组件对面板页面、画布页面的操作
  panelList(): PanelInfo[];                                     // 当前的面板目录(进程启动时带给它)
  info(): AppInfo;                                              // 当前的应用信息(进程启动时带给它)
  relay(m: RelayRequest, host: ComponentHost): void;            // 远程服务的消息
  request(m: AppRequest, host: ComponentHost): void;            // 组件要宿主做的事(带 req 的用 host.reply 回)
  xr(m: XrRequest, host: ComponentHost): void;                  // 组件取用、放掉 VR 运行时
  virtualMic: VirtualMicPort;                                   // 组件的虚拟麦克风调用交给核心；组件不在进程里跑了时 forget 它
  virtualMicState(): VirtualMicState;                           // 当前的虚拟麦克风状态(进程启动时带给它)
}

export class ComponentHost {
  private readonly deps: HostDeps;
  private proc: UtilityProcess | null = null;
  private components: HostComponent[] = [];
  private running = new Map<string, string>();   // 进程在跑的组件：id → 交给进程的条目(JSON，进程按它判断要不要重新加载)；进程没在跑时为空
  private signature = '';
  private crashes: number[] = [];
  private restartTimer: NodeJS.Timeout | undefined;
  private leaving: Promise<void> | null = null;   // 上一个进程正在停止，退出后完成；没有时为 null
  errors = new Map<string, string>();   // 组件 id → 加载错误
  items = new Map<string, StatusItem>(); // 组件 id → 状态栏项
  status: HostStatus = 'idle';

  constructor(deps: HostDeps) {
    this.deps = deps;
  }

  // 要加载的组件变了(含设置、入口文件修改时间)：进程运行中时交由其仅重载有变化的组件，未运行时启动；无组件时停止
  load(components: HostComponent[]): void {
    const sig = JSON.stringify(components);
    if (sig === this.signature && (this.proc || this.status === 'crashed')) return;
    this.signature = sig;
    const ids = new Set(components.map(c => c.id));
    for (const c of this.components) if (!ids.has(c.id)) this.deps.state(c.id, null);
    this.components = components;
    if (this.proc && components.length) {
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
    clearTimeout(this.restartTimer);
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
    clearTimeout(this.restartTimer);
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

  // 进程已退出或正在停止：清除其上报的状态栏项和其组件的状态，其组件排着的虚拟麦克风声音丢掉，通知宿主
  private detach(): void {
    for (const c of this.components) {
      this.deps.diagnostics.stop(c.id);
      this.deps.state(c.id, null);
    }
    this.proc = null;
    this.items.clear();
    this.setRunning([]);
    this.deps.gone(this);
  }

  // 记下进程按 list 加载的组件：之前在跑、不在 list 里或条目变了(进程会重新加载)的组件，交给核心丢掉它排着的虚拟麦克风声音
  private setRunning(list: readonly HostComponent[]): void {
    const next = new Map(list.map(c => [c.id, JSON.stringify(c)]));
    for (const [id, sig] of this.running) if (next.get(id) !== sig) this.deps.virtualMic.forget(id);
    this.running = next;
  }

  // 停止进程：令其卸载全部组件，卸载完成或超过 STOP_MS 后结束进程。期间仅处理其组件数据、日志和异常消息
  private end(): void {
    const p = this.proc;
    if (!p) return;
    this.detach();
    const leaving = new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        this.deps.log(`component host did not unload in ${STOP_MS / 1000}s, killing it`, 'warn');
        p.kill();
      }, STOP_MS);
      p.on('message', (m: FromProcess) => {
        if (m.t === 'stopped') {
          clearTimeout(timer);
          p.kill();
        } else this.onLeaving(p, m);
      });
      p.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.leaving = leaving;
    void leaving.then(() => { if (this.leaving === leaving) this.leaving = null; });
    p.postMessage({ t: 'stop' } satisfies ToProcess);
  }

  // 正在停止的进程发来的消息；已卸载(不在应用信息里)的组件的数据不再写入
  private onLeaving(p: UtilityProcess, m: FromProcess): void {
    if (m.t === 'log') this.deps.log(m.text, m.level ?? 'info', m.id);
    else if (m.t === 'exception') this.deps.diagnostics.add({ type: 'error', process: 'component', ...exceptionSummary(m.stack) });
    else if (m.t === 'storage') {
      const installed = this.deps.info().components.some(c => c.id === m.id);
      p.postMessage(installed ? this.stored(m) : { t: 'reply', req: m.req, value: null, error: '组件已卸载' } satisfies ToProcess);
    }
  }

  // 执行一次组件数据的读写，返回给进程的回复
  private stored({ id, req, call }: Extract<FromProcess, { t: 'storage' }>): ToProcess {
    try {
      return { t: 'reply', req, value: this.deps.storage.call(id, call) };
    } catch (e) {
      return { t: 'reply', req, value: null, error: errorText(e) };
    }
  }

  private spawn(): void {
    const p = utilityProcess.fork(this.deps.file, [], {
      serviceName: this.deps.name, stdio: 'pipe', env: { ...process.env, UV_THREADPOOL_SIZE: THREADPOOL },
    });
    this.proc = p;
    this.status = 'running';
    p.stdout?.on('data', (b: Buffer) => this.deps.log(`component host: ${b.toString().trimEnd()}`));
    p.stderr?.on('data', (b: Buffer) => this.deps.log(`component host: ${b.toString().trimEnd()}`, 'warn'));
    p.on('message', (m: FromProcess) => {
      if (p === this.proc) this.onMessage(m);
    });
    // 意外退出(end() 停止的进程在这之前已经不是 this.proc)
    p.on('exit', code => {
      if (this.proc !== p) return;
      this.detach();
      this.deps.diagnostics.add({
        type: 'crash', process: 'component', reason: 'unexpected-exit', exitCode: code,
        ...this.source(this.components.length === 1 ? this.components[0]?.id : undefined),
      });
      const now = Date.now();
      this.crashes = [...this.crashes.filter(t => now - t < CRASH_WINDOW_MS), now];
      if (this.crashes.length >= CRASH_MAX) {
        this.status = 'crashed';
        this.deps.log(`component host exited ${CRASH_MAX} times in a minute, not restarting`, 'error');
      } else {
        this.status = 'restarting';
        this.deps.log(`component host exited (${code}), restarting in ${RESTART_MS / 1000}s`, 'warn');
        this.restartTimer = setTimeout(() => this.spawn(), RESTART_MS);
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
        const { id, token, action, event } = m;
        if (!this.runs(id) || !Number.isSafeInteger(token)) return;
        const book = this.deps.diagnostics;
        if (action === 'watch') book.watch(id, token, entry => this.post({ t: 'diagnostic', id, token, event: entry }));
        if (action === 'ack' && typeof event === 'string') book.ack(id, token, event);
        if (action === 'stop') book.stop(id, token);
        if (action === 'reset') book.reset(id);
        return;
      }
      case 'exception':
        this.deps.diagnostics.add({ type: 'error', process: 'component', ...this.source(m.id), ...exceptionSummary(m.stack) });
        return;
      case 'loaded':
        if (m.error) {
          this.deps.diagnostics.add({ type: 'load-failed', process: 'component', ...this.source(m.id), ...exceptionSummary(m.stack) });
          this.errors.set(m.id, m.error);
          this.deps.log(`load failed: ${m.error}`, 'error', m.id);
        } else this.errors.delete(m.id);
        return this.deps.changed();
      case 'storage': return this.post(this.stored(m));
      case 'stopped': return;   // 仅正在停止的进程会发，由 end() 处理
      case 'bus': return this.deps.bus(m.channel, m.data);
      case 'log': return this.deps.log(m.text, m.level ?? 'info', m.id);
      case 'status': {
        const item = parseStatusItem(m.item);
        if (item) this.items.set(m.id, item);
        else this.items.delete(m.id);
        return;
      }
      // 只收这个进程正在运行的组件发的；已移出列表的组件卸载时发的清空也不收(移出时已清空)
      case 'state':
        if (this.runs(m.id)) this.deps.state(m.id, m.value ?? null);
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

  // 组件的虚拟麦克风调用交给核心：只认这个进程加载的组件发的；vmBegin 回核心给的结果，不认的组件回 false。
  // vmForget 是组件在进程里卸载了：重新加载时宿主交出新列表之后、旧的那一份卸载之前收下的段由它丢掉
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

  // 虚拟麦克风的状态变了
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
