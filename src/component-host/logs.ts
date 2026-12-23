// 组件的 ctx.logs：宿主转发的运行日志，保留最近 LOG_KEEP 行，新登记的监听先补发已有的行。

import type { LogEntry } from '../shared/public/base.ts';
import type { LogsService } from '../shared/public/main.ts';
import { LOG_KEEP } from '../shared/types.ts';
import type { Link } from './link.ts';
import type { Owned } from './owned.ts';

export interface LogsPart {
  serviceFor(owner: Owned): LogsService;   // 一个组件的 ctx.logs；owner 记录卸载时需释放的资源
  receive(lines: LogEntry[]): void;        // 宿主发来的日志行
}

export function logsPart({ guard }: Link): LogsPart {
  const kept: LogEntry[] = [];
  const listeners = new Set<(line: LogEntry) => void>();
  return {
    serviceFor: owner => ({
      on(fn) {
        for (const line of kept) fn(line);
        listeners.add(fn);
        return owner.add(() => listeners.delete(fn));
      },
    }),
    receive(lines) {
      kept.push(...lines);
      if (kept.length > LOG_KEEP) kept.splice(0, kept.length - LOG_KEEP);
      for (const line of lines) for (const fn of listeners) guard('', 'logs', () => fn(line));
    },
  };
}
