// 探测 SteamVR 并建立连接：未连接时每 PROBE_MS 检查一次，SteamVR 运行时连接。每帧的工作和断开时的清理由各组件自行处理。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../util.ts';

export const PROBE_MS = 5000;        // 未连接时探测 SteamVR 的间隔(毫秒)；断开后按同一间隔重连
const TICK_HZ_MIN = 30;              // 每帧循环的频率范围(Hz)，头显刷新率夹在这个范围里
const TICK_HZ_MAX = 144;

// 头显刷新率为 hz 时每帧循环的间隔(毫秒，整数)
export const tickMs = (hz: number): number => Math.floor(1000 / Math.min(TICK_HZ_MAX, Math.max(TICK_HZ_MIN, hz)));

export interface ProbeDeps {
  connected(): boolean;                          // 已连接时不探测
  running(): boolean;                            // SteamVR 装了且正在运行
  connect(): void;                               // 建立连接；失败时抛出异常
  failed?(): void;                               // 探测或连接失败：释放已分配的资源
  idle?(): void;                                 // 每次探测之前调用一次(未连接时)
  log(text: string, level?: LogLevel): void;
}

export class Probe {
  private readonly deps: ProbeDeps;
  private timer: NodeJS.Timeout | undefined;
  private failure = '';   // 最近一次失败的错误文字，相同错误仅记录一次日志

  constructor(deps: ProbeDeps) {
    this.deps = deps;
  }

  // 立即探测一次，此后按间隔探测；已开始时忽略
  start(): void {
    if (this.timer) return;
    this.check();
    this.timer = setInterval(() => this.check(), PROBE_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private check(): void {
    const { deps } = this;
    if (deps.connected()) return;
    deps.idle?.();
    try {
      if (deps.running()) deps.connect();
      this.failure = '';
    } catch (e) {
      deps.failed?.();
      const text = errorText(e);
      if (text !== this.failure) deps.log(`vr: ${text}`, 'error');
      this.failure = text;
    }
  }
}
