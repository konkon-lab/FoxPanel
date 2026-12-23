// 组件详情里由别的组件放的各节：登记表经 components 服务交出(sections)，组件详情按它画。

import type { Component } from 'vue';
import { createTable } from '@konkon-lab/foxpanel-window';
import type { WindowTable, WindowTableEntry } from '@konkon-lab/foxpanel-sdk';

export const sections: WindowTable = createTable();

// 画出来的一节：key 是登记它的组件和它在该组件各节里的次序，别的组件增减时不变，画着的内容不重新挂载
export interface Section {
  key: string;
  order: number;
  component: Component;
}

export function keyed(entries: readonly WindowTableEntry[]): Section[] {
  const count = new Map<string, number>();
  return entries.map(({ owner, order, component }) => {
    const n = count.get(owner) ?? 0;
    count.set(owner, n + 1);
    return { key: `${owner}:${n}`, order, component: component as Component };
  });
}
