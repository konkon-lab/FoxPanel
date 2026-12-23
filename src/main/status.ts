// 组件上报的状态栏项：记录各组件最新上报的一项，收到时校验。

import type { LeaveReason, PartHost } from './components/part.ts';
import type { Received } from '../shared/host-protocol.ts';
import { isText } from '../shared/schema.ts';
import { STATUS_LEDS, type StatusItem } from '../shared/public/base.ts';
import { isObject } from '../shared/util.ts';

const isLed = (v: unknown): v is StatusItem['led'] => (STATUS_LEDS as readonly unknown[]).includes(v);

// 组件上报的状态栏项：格式不对返回 null
export function parseStatusItem(v: unknown): StatusItem | null {
  if (!isObject(v) || !isLed(v['led']) || !isText(v['label'])) return null;
  const item: StatusItem = { led: v['led'], label: v['label'] };
  if (isText(v['value'])) item.value = v['value'];
  if (isText(v['state'])) item.state = v['state'];
  if (Array.isArray(v['rows'])) {
    item.rows = v['rows'].flatMap((r: unknown) => (isObject(r) && isText(r['label']) && isText(r['value']) ? [{ label: r['label'], value: r['value'] }] : []));
  }
  return item;
}

// 组件进程宿主端处理状态栏项的部分。全部进程共用一张表：一个组件同一时刻仅由一个进程运行
export class StatusItems {
  private readonly reported = new Map<string, StatusItem>();   // 组件 id → 它上报的项

  get items(): ReadonlyMap<string, StatusItem> {
    return this.reported;
  }

  // 组件上报的一项；格式不对的按移除处理
  message(m: Received<'status'>, host: Pick<PartHost, 'runs'>): void {
    if (!host.runs(m.component)) return;
    const item = parseStatusItem(m['item']);
    if (item) this.reported.set(m.component, item);
    else this.reported.delete(m.component);
  }

  // 组件不再运行时移除它的项；重新加载时保留，由组件进程在卸载时移除
  componentLeft(id: string, why: LeaveReason): void {
    if (why === 'removed') this.reported.delete(id);
  }
}
