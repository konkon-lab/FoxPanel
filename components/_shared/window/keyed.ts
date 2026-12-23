// 登记表里的各项画到页面上时的 key；打包时内联，每个组件各有一份。
import type { Component } from 'vue';
import type { WindowTableEntry } from '@konkon-lab/foxpanel-sdk';

export interface KeyedEntry {
  key: string;
  order: number;
  area: string;
  component: Component;
}

// key 是登记它的组件和它在该组件各项里的次序：别的组件增减时不变，画着的内容不重新挂载
export function keyed(entries: readonly WindowTableEntry[]): KeyedEntry[] {
  const count = new Map<string, number>();
  return entries.map(({ owner, order, area, component }) => {
    const n = count.get(owner) ?? 0;
    count.set(owner, n + 1);
    return { key: `${owner}:${n}`, order, area, component: component as Component };
  });
}
