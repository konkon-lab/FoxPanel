// 组件自己的状态：记着各组件的主进程部分最新发布的一份，发给读得到它的页面(主窗口，和加载了该组件的面板页面)；
// 存成 JSON 超过 BUS_MAX 或无法计算大小的丢弃并写一行警告。是组件进程宿主端处理组件状态的部分。只有数据和函数，不导入 electron。

import type { LeaveReason, PartHost } from './components/part.ts';
import { BUS_MAX } from './page-bus.ts';
import { plainSize } from './payload.ts';
import { throttle, WARN_MS } from './throttle.ts';
import type { Received } from '../shared/host-protocol.ts';
import type { Log } from '../shared/types.ts';

export interface StatesDeps {
  send(id: string, value: unknown): void;   // 一个组件的状态变了(null = 清空)：发给读得到它的页面
  log: Log;
  now?(): number;   // 当前时间(毫秒)，警告的限频用；不给时用系统时钟
}

export class ComponentStates {
  private readonly deps: StatesDeps;
  private readonly values = new Map<string, unknown>();   // 组件 id → 最新的状态
  private readonly fresh: (key: string) => boolean;       // 一个组件的一种警告这一次是否写(限频)

  constructor(deps: StatesDeps) {
    this.deps = deps;
    this.fresh = throttle(WARN_MS, deps.now);
  }

  // 组件发布的一份状态(组件进程宿主端转来)：仅接受该进程正在运行的组件的
  message(m: Received<'state'>, host: Pick<PartHost, 'runs'>): void {
    if (host.runs(m.component)) this.set(m.component, m['value'] ?? null);
  }

  // 组件不再运行时清空其状态；重新加载时由组件进程在卸载完后清空
  componentLeft(id: string, why: LeaveReason): void {
    if (why === 'removed') this.set(id, null);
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
    if (this.fresh(`${id} ${why}`)) this.deps.log(`state dropped: ${text}`, 'warn', id);
  }
}
