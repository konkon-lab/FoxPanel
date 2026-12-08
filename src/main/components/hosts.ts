// 几个组件进程合在一起用：大多数主进程组件共用一个进程，清单写了 process: "own" 的组件各自一个进程，写了同一个进程名的共用一个
// (崩了只重启它)；组件变了时各进程只换变了的组件，不重启进程。对外和单个 ComponentHost 一样：总线、日志、应用信息、面板目录、状态栏项都汇总或分发。

import { ComponentHost, type HostDeps } from './host.ts';
import type { AppInfo, HostComponent } from '../../shared/host-protocol.ts';
import type { HostStatus, LogEntry, PanelInfo, StatusItem } from '../../shared/types.ts';

const SHARED = '';   // 共用进程的键；独立进程的键是组件 id，写了进程名的是那个名字
// 几个进程的状态合成一个：取排在最前面的
const WORST: readonly HostStatus[] = ['crashed', 'restarting', 'running', 'idle'];

export interface HostsComponent extends HostComponent {
  group: string;   // 所在进程的键：空串 = 共用的那个进程，独立进程的是组件 id，写了进程名的是那个名字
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
        for (const h of this.hosts.values()) if (h !== host) h.bus(channel, data);
        this.deps.bus(channel, data);
      },
    });
    return host;
  }

  // 按计划分进程；计划里没有的进程停掉。停掉的进程自己不上报，它带走的状态由这里通知
  load(list: readonly HostsComponent[]): void {
    const groups = new Map<string, HostComponent[]>([[SHARED, []]]);
    for (const { group, ...c } of list) groups.set(group, [...groups.get(group) ?? [], c]);
    let stopped = false;
    for (const [key, h] of this.hosts) {
      if (groups.has(key)) continue;
      h.stop();
      this.hosts.delete(key);
      stopped = true;
    }
    for (const [key, comps] of groups) {
      let h = this.hosts.get(key);
      if (!h) this.hosts.set(key, h = this.make(key));
      h.load(comps);
    }
    if (stopped) this.deps.changed();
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

  get items(): ReadonlyMap<string, StatusItem> {
    return new Map(this.all.flatMap(h => [...h.items]));
  }

  // 重新启动崩溃停下的进程
  restart(): void {
    for (const h of this.all) if (h.status === 'crashed') h.restart();
  }

  stop(): void {
    for (const h of this.all) h.stop();
  }

  info(info: AppInfo): void {
    for (const h of this.all) h.info(info);
  }

  panels(list: PanelInfo[]): void {
    for (const h of this.all) h.panels(list);
  }

  logs(lines: LogEntry[]): void {
    for (const h of this.all) h.logs(lines);
  }

  bus(channel: string, data: unknown): void {
    for (const h of this.all) h.bus(channel, data);
  }
}
