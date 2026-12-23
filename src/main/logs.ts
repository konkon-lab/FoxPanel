// 运行日志：宿主和组件写的每一行记进内存(最近 LOG_KEEP 行)，新行合并后推出去(主窗口、组件进程)。写文件由日志组件做。

import type { Clock } from './clock.ts';
import type { LogEntry, LogLevel } from '../shared/public/base.ts';
import { LOG_KEEP } from '../shared/types.ts';

const PUSH_MS = 300;       // 新行合并推送的间隔

// 写一行运行日志：level 默认 info，source 是组件 id(空 = 宿主)
export type Log = (text: string, level?: LogLevel, source?: string) => void;

export class LogBook {
  private readonly entries: LogEntry[] = [];
  private pending: LogEntry[] = [];
  private cancelPush: (() => void) | null = null;   // 已排定的一次推送的取消函数
  private next = 1;
  private readonly push: (lines: LogEntry[]) => void;
  private readonly clock: Clock;

  constructor(push: (lines: LogEntry[]) => void, clock: Clock) {
    this.push = push;
    this.clock = clock;
  }

  get list(): LogEntry[] {
    return [...this.entries];
  }

  // 写一行；source 为空 = 宿主，否则是组件 id
  add(source: string, text: string, level: LogLevel = 'info'): void {
    const e: LogEntry = { id: this.next++, time: this.clock.now(), level, source, text };
    this.entries.push(e);
    if (this.entries.length > LOG_KEEP) this.entries.splice(0, this.entries.length - LOG_KEEP);
    const stamp = new Date(e.time).toLocaleTimeString('zh-CN', { hour12: false });
    console.log(`${stamp} [${level[0]!.toUpperCase()}] ${source || 'host'} ${text}`);
    this.pending.push(e);
    this.cancelPush ??= this.clock.setTimer(() => {
      this.cancelPush = null;
      const lines = this.pending;
      this.pending = [];
      this.push(lines);
    }, PUSH_MS);
  }

  stop(): void {
    this.cancelPush?.();
  }
}
