// 页面渲染的显卡选择：启动时把持久设备标识映射到本次 LUID，设备缺失时用高性能显卡。

import type { GraphicsState } from '../shared/public/fox.ts';
import { errorText } from '../shared/util.ts';
import type { Log } from './logs.ts';

// 显卡：id 是设备的持久标识，luid 只用于本次 Windows 启动
export interface GraphicsAdapter {
  vendor?: number;   // PCI 厂商编号
  id: string;
  name: string;
  luid: string;
}

// 本次设备枚举：部分设备无法读取时保留其余设备，首选设备无法识别时 preferred 为空
export interface GraphicsCatalog {
  adapters: GraphicsAdapter[];
  preferred: string;
  error: string;
}

export interface GraphicsDeps {
  list(): GraphicsCatalog;
  commandLine: {
    appendSwitch(name: string, value?: string): void;
    removeSwitch(name: string): void;
  };
  log: Log;
}

export class Graphics {
  readonly vendor: number | undefined;
  private readonly deps: GraphicsDeps;
  private readonly selected: string;
  private readonly applied: string;
  private adapters: GraphicsAdapter[] = [];
  private preferred = '';
  private error = '';

  // 必须在 Electron ready 和 GPU 进程启动前创建
  constructor(selected: string, deps: GraphicsDeps) {
    this.deps = deps;
    this.selected = selected;
    this.scan();
    const matches = this.adapters.filter(a => a.id === selected);
    const adapter = matches.length === 1 ? matches[0] : undefined;
    this.vendor = (adapter ?? this.adapters.find(a => a.id === this.preferred))?.vendor;
    this.applied = selected === 'system' ? 'system' : adapter?.id ?? 'high-performance';
    for (const name of ['force_high_performance_gpu', 'force_low_power_gpu', 'use-adapter-luid']) deps.commandLine.removeSwitch(name);
    if (adapter) {
      deps.commandLine.appendSwitch('use-angle', 'd3d11');
      deps.commandLine.appendSwitch('use-adapter-luid', adapter.luid);
      deps.log(`graphics: ${adapter.name}, LUID ${adapter.luid}`);
    } else {
      if (this.applied === 'high-performance') deps.commandLine.appendSwitch('force_high_performance_gpu');
      if (selected !== this.applied) deps.log('graphics: selected adapter unavailable, using high-performance GPU', 'warn');
      deps.log(`graphics: ${this.applied}`);
    }
  }

  // 刷新可选设备；运行中的 GPU 选择不随列表变化
  read(): GraphicsState {
    this.scan();
    return {
      adapters: this.adapters.map(({ id, name }) => ({ id, name })),
      selected: this.selected, applied: this.applied,
      preferred: this.preferred, error: this.error,
    };
  }

  private scan(): void {
    let message = '';
    try {
      const catalog = this.deps.list();
      this.adapters = catalog.adapters;
      this.preferred = catalog.preferred;
      message = catalog.error;
    } catch (e) {
      this.adapters = [];
      this.preferred = '';
      message = errorText(e);
    }
    if (message && message !== this.error) this.deps.log(`graphics enumeration failed: ${message}`, 'warn');
    this.error = message;
  }
}
