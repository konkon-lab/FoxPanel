// 统一管理多个组件进程：大多数主进程组件共用一个进程，清单写了 process: "own" 的组件各自一个进程，写了同一个进程名的共用一个
// (崩溃时仅重启该进程)；组件变化时各进程仅重载有变化的组件，不重启进程。各进程的状态和加载错误在此汇总，发给组件进程的消息在此分发。

import { ComponentHost, type HostDeps } from './host.ts';
import type { HostPart } from './part.ts';
import type { HostComponent, ToProcess } from '../../shared/host-protocol.ts';
import type { HostStatus } from '../../shared/public/components.ts';

const SHARED = '';   // 共用进程的键；独立进程的键是组件 id，指定了进程名的为该进程名
// 几个进程的状态合成一个：取排在最前面的
const WORST: readonly HostStatus[] = ['crashed', 'restarting', 'running', 'idle'];

export interface HostsComponent extends HostComponent {
  group: string;   // 所在进程的键：空串表示共用进程，独立进程为组件 id，指定了进程名的为该进程名
}

// 各进程共用的依赖；进程名由 ComponentHosts 按进程起
export type HostsDeps = Omit<HostDeps, 'name'>;

export class ComponentHosts {
  private readonly deps: HostsDeps;
  private readonly hosts = new Map<string, ComponentHost>();

  constructor(deps: HostsDeps) {
    this.deps = deps;
  }

  // 一个进程：它发出的总线消息也转给其他进程
  private make(key: string): ComponentHost {
    const host = new ComponentHost({
      ...this.deps,
      name: key === SHARED ? 'FoxPanel 组件' : `FoxPanel ${key}`,
      bus: (channel, data) => {
        for (const h of this.hosts.values()) if (h !== host) h.post({ t: 'bus', channel, data });
        this.deps.bus(channel, data);
      },
    });
    return host;
  }

  // 按计划分进程；计划里没有的进程停掉，它退出之前保留在 hosts 里，期间组件再次启用时等它退出后再启动
  load(list: readonly HostsComponent[]): void {
    const ids = new Set(list.map(c => c.id));
    const parts: readonly HostPart[] = Object.values(this.deps.parts);
    for (const part of parts) part.planned?.(ids);
    const groups = new Map<string, HostComponent[]>([[SHARED, []]]);
    for (const { group, ...c } of list) groups.set(group, [...groups.get(group) ?? [], c]);
    for (const [key, h] of this.hosts) {
      if (groups.has(key)) continue;
      if (h.empty) this.hosts.delete(key);
      else if (h.active) h.load([]);
    }
    for (const [key, comps] of groups) {
      let h = this.hosts.get(key);
      if (!h) this.hosts.set(key, h = this.make(key));
      h.load(comps);
    }
  }

  private get all(): ComponentHost[] {
    return [...this.hosts.values()];
  }

  get status(): HostStatus {
    const list = this.all.map(h => h.status);
    return WORST.find(s => list.includes(s)) ?? 'idle';
  }

  get errors(): ReadonlyMap<string, string> {
    return new Map(this.all.flatMap(h => [...h.errors]));
  }

  // 重新启动崩溃停下的进程
  restart(): void {
    for (const h of this.all) if (h.status === 'crashed') h.restart();
  }

  // 停止全部进程，各进程卸载组件并退出后完成
  async stop(): Promise<void> {
    await Promise.all(this.all.map(h => h.stop()));
  }

  // 发给全部运行中的进程；未运行的进程不接收，启动时取得当时的状态
  broadcast(m: ToProcess): void {
    for (const h of this.all) h.post(m);
  }
}
