// 虚拟麦克风(核心)：定时经后端查询各支麦克风在系统中的情况，连接驱动处于运行状态的各支的声音缓冲；
// 组件经宿主转来的声音由 Router 交给各支的 Feed 续写。给组件的状态、给主窗口的状态变化时经依赖通知；
// 主窗口请求的恢复录音音量、安装和重新安装驱动交由后端执行。不导入 electron，驱动相关的调用均在后端(backend.ts)，时钟由依赖提供。

import type { LogLevel } from '../../shared/public/base.ts';
import type { VirtualMicAct, VirtualMicRow, VirtualMicSetup, VirtualMicSetupAction, VirtualMicSetupResult, VirtualMicView } from '../../shared/public/fox.ts';
import type { VirtualMicState } from '../../shared/public/main.ts';
import type { Log } from '../logs.ts';
import { errorText, isObject } from '../../shared/util.ts';
import type { BackendMic, InstallOutcome, MicBackend } from './backend.ts';
import { Feed } from './feed.ts';
import { headerProblem, type Memory } from './layout.ts';
import { MAX_MICS, MIC_INDEXES } from './mics.ts';
import type { VirtualMicPort } from './port.ts';
import { Router } from './router.ts';

const SCAN_MS = 3000;         // 查询各支麦克风的间隔(毫秒)
const IDLE_MS = 500;          // 无声音排队时续写的间隔(毫秒)：仅检查是否有程序在录
const PUMP_MS = 20;           // 有声音排队时续写的间隔(毫秒)，远小于领先量 250 毫秒
const LATE_LOG_MS = 10_000;   // 续写未赶上的警告的最小记录间隔(毫秒)

export interface VirtualMicDeps {
  backend: MicBackend;
  now(): number;                                // 单调时钟(毫秒)
  setTimer(fn: () => void, ms: number): () => void;   // 过 ms 毫秒调 fn；返回取消函数
  pid: number;                                 // 本进程的进程号
  log: Log;                                     // 组件的调用引起的警告来源为该组件，其余来源为核心
  stateChanged(state: VirtualMicState): void;   // 给组件的状态已变化
  viewChanged(view: VirtualMicView): void;      // 给主窗口的状态已变化
}

// 收窄主窗口发来的一项操作：install、reinstall 不带其他字段，gain 带麦克风的编号；格式不符时为 null
function readAct(v: unknown): VirtualMicAct | null {
  if (!isObject(v)) return null;
  const { action, mic } = v;
  if (action === 'install' || action === 'reinstall') return Object.keys(v).length === 1 ? { action } : null;
  if (action !== 'gain') return null;
  return typeof mic === 'number' && Number.isInteger(mic) && mic >= 0 && mic < MAX_MICS ? { action, mic } : null;
}

// 安装驱动的结果写入日志时的用词
const SETUP_WORDS: Readonly<Record<VirtualMicSetupAction, { did: string; doing: string }>> = {
  install: { did: 'installed', doing: 'install' },
  reinstall: { did: 'reinstalled', doing: 'reinstall' },
};

// 后端给出的安装结果 → 状态中的结果(失败的原因仅写入日志)
function resultOf(action: VirtualMicSetupAction, outcome: InstallOutcome): VirtualMicSetupResult {
  switch (outcome.kind) {
    case 'done': return { action, outcome: 'done', reboot: outcome.reboot };
    case 'cancelled': return { action, outcome: 'cancelled' };
    case 'failed': return { action, outcome: 'failed', step: outcome.step, code: outcome.code };
  }
}

// 错误码按无符号 32 位写成 0x%08X
const hex = (code: number): string => `0x${(code >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;

export class VirtualMic implements VirtualMicPort {
  private readonly deps: VirtualMicDeps;
  private readonly backend: MicBackend;
  private readonly feeds = MIC_INDEXES.map(() => new Feed());
  private readonly lines: (Memory | null)[] = MIC_INDEXES.map(() => null);   // 各支已连接的声音缓冲
  private readonly capturing = MIC_INDEXES.map(() => false);
  private readonly router: Router;
  private readonly reported = new Set<string>();   // 只记录一次的日志
  private mics: BackendMic[] = [];                 // 上一次查询到的各支；此后声音输送出错的一支，其情况为 reconnecting
  private setup: VirtualMicSetup = { running: null, last: null };   // 安装驱动：正在执行的操作、上一次的结果
  private lateLogged = -Infinity;
  private running = false;
  private cancelPump: (() => void) | null = null;   // 取消已排定的一次续写
  private cancelScan: (() => void) | null = null;   // 取消已排定的一次查询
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

  // 开始查询各支麦克风并续写
  start(): void {
    if (this.running) return;
    this.running = true;
    this.refresh();
    this.publish();
    this.schedule(0);
    this.scheduleScan();
  }

  // 每隔 SCAN_MS 查询一次；下一次在本次查询之前排定，本次抛出时后续的查询仍进行
  private scheduleScan(): void {
    this.cancelScan = this.deps.setTimer(() => {
      this.scheduleScan();
      this.refresh();
      this.publish();
    }, SCAN_MS);
  }

  // 停止：取消计时，断开全部声音缓冲
  stop(): void {
    this.running = false;
    this.cancelPump?.();
    this.cancelScan?.();
    this.cancelPump = this.cancelScan = null;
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

  // 给组件的状态：系统中存在设备的各支
  state(): VirtualMicState {
    return {
      mics: this.rows().filter(r => r.device.kind !== 'absent').map(r => ({ index: r.index, name: r.name, ready: r.ready, capturing: r.capturing })),
    };
  }

  // 给主窗口的状态
  view(): VirtualMicView {
    return { driver: this.backend.driver, mics: this.rows(), setup: { ...this.setup } };
  }

  // 主窗口请求的操作：录音音量恢复为 0 dB 并取消静音；安装、重新安装驱动(不等待完成，结果在给主窗口的状态中)。格式不符时记一行日志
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

  // 安装或重新安装驱动：已在安装、或程序未附带安装包时不执行，记一行日志。开始时清除上一次的结果；完成后记日志，在状态中记录结果，
  // 重新查询各支麦克风。后端的 install 抛出视为失败。停止之后才完成的仅记录结果和日志，不再查询
  private async setupDriver(action: VirtualMicSetupAction): Promise<void> {
    const words = SETUP_WORDS[action];
    const busy = this.setup.running;
    if (busy) return this.deps.log(`virtual microphone: driver ${words.doing} ignored: the driver ${SETUP_WORDS[busy].doing} is still running`, 'warn');
    if (!this.backend.driver?.included) return this.deps.log(`virtual microphone: driver ${words.doing} ignored: no driver package is included`, 'warn');
    this.setup = { running: action, last: null };
    this.publish();
    let outcome: InstallOutcome;
    try {
      outcome = await this.backend.install(action);
    } catch (e) {
      outcome = { kind: 'failed', step: 'start', error: errorText(e), code: 0 };
    }
    this.setup = { running: null, last: resultOf(action, outcome) };
    if (outcome.kind === 'done') this.deps.log(`virtual microphone: driver ${words.did}${outcome.reboot ? ', a restart is needed' : ''}`);
    else if (outcome.kind === 'cancelled') this.deps.log(`virtual microphone: driver ${words.doing} cancelled`, 'warn');
    else this.deps.log(`virtual microphone: driver ${words.doing} failed at ${outcome.step}: ${outcome.error}${outcome.code === 0 ? '' : ` (code ${hex(outcome.code)})`}`, 'error');
    if (!this.running) return;
    this.refresh();
    this.publish();
  }

  // 各支麦克风，按编号排列：编号 0 的一支始终列出(系统中不存在时为 absent)，其余仅在系统中存在时列出
  private rows(): VirtualMicRow[] {
    return MIC_INDEXES.flatMap(index => {
      const found = this.mics.find(m => m.index === index);
      if (!found && index !== 0) return [];
      return [{
        index,
        name: found?.name ?? this.backend.name(index),
        device: found?.device ?? { kind: 'absent' },
        ready: this.lines[index] != null,
        capturing: this.backend.readsCapture ? this.capturing[index] === true : null,
        endpoint: found?.endpoint ?? null,
      }];
    });
  }

  // 两份状态中有变化的发出通知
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

  // ---------- 查询各支麦克风，连接声音缓冲 ----------

  // 查询一遍各支麦克风：驱动在运行的连接缓冲，其余断开。无法查询时沿用上一次的结果，记一行日志。停止之后不查询
  private refresh(): void {
    if (!this.running) return;
    try {
      this.mics = this.backend.scan();
      this.reported.delete('scan');
    } catch (e) {
      this.once('scan', `virtual microphone: cannot read the devices: ${errorText(e)}`, 'error');
    }
    const running = new Set(this.mics.filter(m => m.device.kind === 'running').map(m => m.index));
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
    this.cancelPump?.();
    this.cancelPump = this.deps.setTimer(() => this.pump(), delay);
  }

  private pump(): void {
    this.cancelPump = null;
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
      this.service(index, now);
      busy ||= feed.busy;
    }
    this.router.sweep();
    this.publish();
    this.schedule(busy ? PUMP_MS : IDLE_MS);
  }

  // 续写之后由后端处理已连接的一支的声音。出错时立即断开，其情况记为 reconnecting，至下一次查询再连接
  private service(index: number, now: number): void {
    if (!this.lines[index]) return;
    try {
      this.backend.service(index, now);
    } catch (e) {
      this.deps.log(`virtual microphone ${index} failed: ${errorText(e)}`, 'error');
      this.disconnect(index);
      this.mics = this.mics.map(m => (m.index === index ? { ...m, device: { kind: 'reconnecting' } } : m));
    }
  }
}
