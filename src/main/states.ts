// 组件自己的状态：记着各组件的主进程部分最新发布的一份，发给读得到它的页面(主窗口，和加载了该组件的面板页面)；
// 存成 JSON 超过 BUS_MAX 或无法计算大小的丢弃并写一行警告。只有数据和函数，不导入 electron。

import { BUS_MAX } from './page-bus.ts';
import { plainSize } from './payload.ts';
import type { Log } from '../shared/types.ts';

const WARN_MS = 10_000;   // 同一个组件的同一种警告最少隔这么久写一行(毫秒)

export interface StatesDeps {
  send(id: string, value: unknown): void;   // 一个组件的状态变了(null = 清空)：发给读得到它的页面
  log: Log;
  now?(): number;   // 当前时间(毫秒)，警告的限频用；不给时用系统时钟
}

export class ComponentStates {
  private readonly deps: StatesDeps;
  private readonly values = new Map<string, unknown>();   // 组件 id → 最新的状态
  private readonly warned = new Map<string, number>();    // 组件 id 和原因 → 上次写警告的时间

  constructor(deps: StatesDeps) {
    this.deps = deps;
  }

  // 组件 id 的状态写成 value(null = 清空)：超过大小上限或不是普通数据的丢弃；清空没有状态的组件时不发
  set(id: string, value: unknown): void {
    if (value === null) {
      if (this.values.delete(id)) this.deps.send(id, null);
      return;
    }
    const size = plainSize(value);
    if (size === null || size > BUS_MAX) {
      this.warn(id, size === null ? 'plain' : 'size', size === null ? 'it holds something other than plain data' : `it is over ${BUS_MAX / 1024} KB`);
      return;
    }
    this.values.set(id, value);
    this.deps.send(id, value);
  }

  // 读得到的各组件的状态：组件 id → 状态；reads 判断一个组件读不读得到
  list(reads: (id: string) => boolean): Record<string, unknown> {
    return Object.fromEntries([...this.values].filter(([id]) => reads(id)));
  }

  private warn(id: string, why: string, text: string): void {
    const key = `${id} ${why}`;
    const now = (this.deps.now ?? Date.now)();
    const last = this.warned.get(key);
    if (last !== undefined && now - last < WARN_MS) return;
    this.warned.set(key, now);
    this.deps.log(`state dropped: ${text}`, 'warn', id);
  }
}
