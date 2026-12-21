// 虚拟麦克风(核心)：定时经后端查几支麦克风在系统里的情况，接上驱动在运行的那几支的声音缓冲；
// 组件经宿主转来的声音由 Router 交给各支的 Feed 续写进去。给组件的状态、给主窗口的状态变了时经依赖告诉出去；
// 主窗口要的恢复录音音量、安装和重新安装驱动交给后端做。不导入 electron，驱动相关的调用都在后端(backend.ts)，时钟由依赖给。

import type {
  Log, LogLevel, VirtualMicAct, VirtualMicRow, VirtualMicSetup, VirtualMicSetupAction, VirtualMicState, VirtualMicView,
} from '../../shared/types.ts';
import { errorText, isObject } from '../../shared/util.ts';
import type { BackendMic, InstallOutcome, MicBackend } from './backend.ts';
import { Feed } from './feed.ts';
import { headerProblem, type Memory } from './layout.ts';
import { MAX_MICS, MIC_INDEXES } from './mics.ts';
import type { VirtualMicPort } from './port.ts';
import { Router } from './router.ts';

const SCAN_MS = 3000;         // 隔多久查一次各支麦克风(毫秒)
const IDLE_MS = 500;          // 没有声音排着时续写的间隔(毫秒)：只看有没有程序在录
const PUMP_MS = 20;           // 有声音排着时续写的间隔(毫秒)，比领先量 250 毫秒短得多
const LATE_LOG_MS = 10_000;   // 续写没赶上的警告至少隔这么久记一次(毫秒)
const START_STEP = 'start';   // 后端的 install 抛出时，失败记在这一步

export interface VirtualMicDeps {
  backend: MicBackend;
  now(): number;                                // 单调时钟(毫秒)
  pid: number;                                  // 本进程的进程号
  log: Log;                                     // 组件的调用引起的警告来源是那个组件，别的来源是核心
  stateChanged(state: VirtualMicState): void;   // 给组件的状态变了
  viewChanged(view: VirtualMicView): void;      // 给主窗口的状态变了
}

// 主窗口发来的一件事收窄：install、reinstall 不带别的字段，gain 带麦克风的编号；格式不对时为 null
function readAct(v: unknown): VirtualMicAct | null {
  if (!isObject(v)) return null;
  const { action, mic } = v;
  if (action === 'install' || action === 'reinstall') return Object.keys(v).length === 1 ? { action } : null;
  if (action !== 'gain') return null;
  return typeof mic === 'number' && Number.isInteger(mic) && mic >= 0 && mic < MAX_MICS ? { action, mic } : null;
}

// 装驱动的结果写进日志用的说法
const SETUP_WORDS: Readonly<Record<VirtualMicSetupAction, { did: string; doing: string }>> = {
  install: { did: 'installed', doing: 'install' },
  reinstall: { did: 'reinstalled', doing: 'reinstall' },
};

// 错误码按无符号 32 位写成 0x%08X
const hex = (code: number): string => `0x${(code >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;

export class VirtualMic implements VirtualMicPort {
  private readonly deps: VirtualMicDeps;
  private readonly backend: MicBackend;
  private readonly feeds = MIC_INDEXES.map(() => new Feed());
  private readonly lines: (Memory | null)[] = MIC_INDEXES.map(() => null);   // 各支接上的声音缓冲
  private readonly capturing = MIC_INDEXES.map(() => false);
  private readonly router: Router;
  private readonly reported = new Set<string>();   // 记过一次就不再记的日志
  private mics: BackendMic[] = [];                 // 上一次查到的各支
  private setup: VirtualMicSetup = { running: null, last: null };   // 装驱动：正在做的、上一次的结果
  private lateLogged = -Infinity;
  private running = false;
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  private lastState = '';
  private lastView = '';

  constructor(deps: VirtualMicDeps) {
    this.deps = deps;
    this.backend = deps.backend;
    this.router = new Router({
      feed: mic => (this.lines[mic] ? (this.feeds[mic] ?? null) : null),
      now: () => deps.now(),
      started: () => this.schedule(0),
      log: (text, level, source) => deps.log(text, level, source),
    });
  }

  // 开始查各支麦克风、续写；程序没带驱动的安装包时记一行
  start(): void {
    if (this.running) return;
    this.running = true;
    if (!this.backend.included) this.deps.log('virtual microphone: no driver package is included', 'warn');
    this.refresh();
    this.publish();
    this.schedule(0);
    this.scanTimer = setInterval(() => {
      this.refresh();
      this.publish();
    }, SCAN_MS);
  }

  // 停下：计时器停掉，声音缓冲都断开
  stop(): void {
    this.running = false;
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    if (this.scanTimer) clearInterval(this.scanTimer);
    this.pumpTimer = this.scanTimer = null;
    for (const index of MIC_INDEXES) this.disconnect(index);
  }

  // ---------- 组件经宿主转来的调用(VirtualMicPort) ----------

  begin(component: string, clip: unknown, mic: unknown): boolean {
    return this.router.begin(component, clip, mic);
  }

  audio(component: string, clip: unknown, pcm: unknown): void {
    this.router.audio(component, clip, pcm);
  }

  end(component: string, clip: unknown): void {
    this.router.end(component, clip);
  }

  cancel(component: string, clip: unknown): void {
    this.router.cancel(component, clip);
  }

  forget(component: string): void {
    this.router.forget(component, this.feeds);
  }

  // ---------- 状态 ----------

  // 给组件的状态：装着的几支
  state(): VirtualMicState {
    return {
      mics: this.rows().filter(r => r.device !== 'absent').map(r => ({ index: r.index, name: r.name, ready: r.ready, capturing: r.capturing })),
    };
  }

  // 给主窗口的状态
  view(): VirtualMicView {
    return { driverIncluded: this.backend.included, mics: this.rows(), setup: { ...this.setup } };
  }

  // 主窗口要做的事：录音音量恢复为 0 dB 并取消静音；安装、重新安装驱动(不等装完，结果在给主窗口的状态里)。格式不对的记一行
  act(raw: unknown): void {
    const a = readAct(raw);
    if (!a) return this.deps.log('virtual microphone: act ignored: bad message', 'warn');
    if (a.action !== 'gain') {
      void this.setupDriver(a.action);
      return;
    }
    try {
      if (this.backend.resetGain(a.mic)) this.deps.log(`virtual microphone ${a.mic} set to 0 dB and unmuted`);
      else this.deps.log(`virtual microphone ${a.mic} has no active recording endpoint`, 'warn');
    } catch (e) {
      this.deps.log(`virtual microphone: cannot reset the volume of microphone ${a.mic}: ${errorText(e)}`, 'error');
    }
    this.refresh();
    this.publish();
  }

  // 安装或重新安装驱动：已经在装、或程序没带安装包时不做，记一行。开始时清掉上一次的结果；装完记日志，在状态里记下结果，
  // 重查各支麦克风。后端的 install 抛出算失败。停下之后才装完的只记结果和日志，不再查
  private async setupDriver(action: VirtualMicSetupAction): Promise<void> {
    const words = SETUP_WORDS[action];
    const busy = this.setup.running;
    if (busy) return this.deps.log(`virtual microphone: driver ${words.doing} ignored: the driver ${SETUP_WORDS[busy].doing} is still running`, 'warn');
    if (!this.backend.included) return this.deps.log(`virtual microphone: driver ${words.doing} ignored: no driver package is included`, 'warn');
    this.setup = { running: action, last: null };
    this.publish();
    let outcome: InstallOutcome;
    try {
      outcome = await this.backend.install(action);
    } catch (e) {
      outcome = { kind: 'failed', step: START_STEP, error: errorText(e), code: 0 };
    }
    this.setup = {
      running: null,
      last: {
        action,
        outcome: outcome.kind,
        code: outcome.kind === 'failed' ? outcome.code : 0,
        reboot: outcome.kind === 'done' && outcome.reboot,
      },
    };
    if (outcome.kind === 'done') this.deps.log(`virtual microphone: driver ${words.did}${outcome.reboot ? ', a restart is needed' : ''}`);
    else if (outcome.kind === 'cancelled') this.deps.log(`virtual microphone: driver ${words.doing} declined at the UAC prompt`, 'warn');
    else this.deps.log(`virtual microphone: driver ${words.doing} failed at ${outcome.step}: ${outcome.error}${outcome.code === 0 ? '' : ` (code ${hex(outcome.code)})`}`, 'error');
    if (!this.running) return;
    this.refresh();
    this.publish();
  }

  // 各支麦克风，按编号排：编号 0 那一支一直列着(系统里没有时是 absent)，别的系统里有才列
  private rows(): VirtualMicRow[] {
    return MIC_INDEXES.flatMap(index => {
      const found = this.mics.find(m => m.index === index);
      if (!found && index !== 0) return [];
      return [{
        index,
        name: found?.name ?? this.backend.name(index),
        device: found?.device ?? 'absent',
        problem: found?.problem ?? 0,
        ready: this.lines[index] != null,
        capturing: this.backend.readsCapture ? this.capturing[index] === true : null,
        endpoint: found?.endpoint ?? null,
      }];
    });
  }

  // 两份状态有变化的告诉出去
  private publish(): void {
    if (!this.running) return;
    const state = this.state();
    const stateText = JSON.stringify(state);
    if (stateText !== this.lastState) this.deps.stateChanged(state);
    this.lastState = stateText;
    const view = this.view();
    const viewText = JSON.stringify(view);
    if (viewText !== this.lastView) this.deps.viewChanged(view);
    this.lastView = viewText;
  }

  private once(key: string, text: string, level: LogLevel = 'warn'): void {
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.deps.log(text, level);
  }

  // ---------- 查各支麦克风，接声音缓冲 ----------

  // 查一遍各支麦克风：驱动在运行的接上缓冲，别的断开。查不了时沿用上一次查到的，记一行。停下之后不查
  private refresh(): void {
    if (!this.running) return;
    try {
      this.mics = this.backend.scan();
      this.reported.delete('scan');
    } catch (e) {
      this.once('scan', `virtual microphone: cannot read the devices: ${errorText(e)}`, 'error');
    }
    const running = new Set(this.mics.filter(m => m.device === 'running').map(m => m.index));
    for (const index of MIC_INDEXES) {
      if (running.has(index)) this.connect(index);
      else this.disconnect(index);
    }
  }

  private connect(index: number): void {
    if (this.lines[index]) return;
    let line: Memory | null;
    try {
      line = this.backend.open(index);
    } catch (e) {
      this.once(`open:${index}`, `virtual microphone: cannot open the buffer of microphone ${index}: ${errorText(e)}`, 'error');
      return;
    }
    if (!line) return;
    try {
      const problem = headerProblem(line);
      if (problem) throw new Error(`unexpected header: ${problem}`);
      this.feeds[index]?.attach(line, this.deps.pid);
    } catch (e) {
      this.feeds[index]?.attach(null, this.deps.pid);
      this.close(index);
      this.once(`open:${index}`, `virtual microphone: cannot use the buffer of microphone ${index}: ${errorText(e)}`, 'error');
      return;
    }
    this.lines[index] = line;
    this.reported.delete(`open:${index}`);
    const driver = this.mics.find(m => m.index === index)?.driver;
    this.deps.log(`virtual microphone ${index} connected${driver ? ` (driver ${driver})` : ''}`);
  }

  private disconnect(index: number): void {
    if (!this.lines[index]) return;
    this.feeds[index]?.attach(null, this.deps.pid);
    this.close(index);
    this.lines[index] = null;
    this.capturing[index] = false;
    this.deps.log(`virtual microphone ${index} disconnected`);
  }

  private close(index: number): void {
    try {
      this.backend.close(index);
    } catch (e) {
      this.deps.log(`virtual microphone: cannot close the buffer of microphone ${index}: ${errorText(e)}`, 'warn');
    }
  }

  // ---------- 续写 ----------

  private schedule(delay: number): void {
    if (!this.running) return;
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.pumpTimer = setTimeout(() => this.pump(), delay);
  }

  private pump(): void {
    this.pumpTimer = null;
    const now = this.deps.now();
    let busy = false;
    for (const index of MIC_INDEXES) {
      const feed = this.feeds[index];
      if (!feed) continue;
      const r = feed.pump(now);
      this.capturing[index] = r.capturing;
      if (r.late && now - this.lateLogged >= LATE_LOG_MS) {
        this.lateLogged = now;
        this.deps.log(`virtual microphone ${index} ran dry while audio was waiting: writing fell behind`, 'warn');
      }
      busy ||= feed.busy;
    }
    this.router.sweep();
    this.publish();
    this.schedule(busy ? PUMP_MS : IDLE_MS);
  }
}
