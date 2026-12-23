// 主窗口的登记表：宿主自己的几张(页面、插槽、设置页)和页面组件用 createTable 建的，排序、归属、整批替换都在这里。
// 一个组件(重新)加载期间，它的登记暂存着，表里旧的各项保持不变；加载完成时整批替换，页面上的内容不会短暂缺失。

import { markRaw, shallowRef } from 'vue';
import type { WindowTable, WindowTableEntry } from '../shared/public/window.ts';

export interface Entry {
  owner: string;          // 登记它的组件 id
  order: number;          // 小的在前
  index: number;          // 所在组件的顺序，order 相同时按它排
}

export interface Table<T extends Entry> {
  readonly entries: readonly T[];   // 响应式，按顺序
  add(item: T): () => void;         // 登记一项，返回撤销函数
}

interface TableRules<T> {
  same?(a: T, b: T): boolean;                     // 同一个组件的两次登记是不是同一项：后一次替换前一次；没写时各算一项
  fits?(item: T, others: readonly T[]): boolean;  // 别的组件已有 others 时这一项能不能登记；没写时都能
}

type TableEntry = WindowTableEntry & Entry;

const loading = new Set<string>();                         // 正在(重新)加载的组件
const swaps = new Set<(owner: string) => void>();          // 每张表整批替换一个组件的登记
const made = new Map<unknown, Table<TableEntry>>();        // 页面组件建的表 → 它的登记处

const byOrder = (a: Entry, b: Entry): number => a.order - b.order || a.index - b.index;

export function newTable<T extends Entry>({ same = () => false, fits = () => true }: TableRules<T> = {}): Table<T> {
  const list = shallowRef<readonly T[]>([]);
  const held = new Map<string, T[]>();                     // 加载中的组件 → 暂存的登记
  // list 里加一项；同一个组件的同一项由它替换
  const put = (from: readonly T[], item: T): T[] => [...from.filter(e => e.owner !== item.owner || !same(e, item)), item].sort(byOrder);
  const others = (owner: string): readonly T[] => list.value.filter(e => e.owner !== owner);

  swaps.add(owner => {
    const next = held.get(owner) ?? [];
    held.delete(owner);
    const rest = others(owner);
    if (next.length || rest.length !== list.value.length) list.value = [...rest, ...next.filter(e => fits(e, rest))].sort(byOrder);
  });

  return {
    get entries() { return list.value; },
    add(item) {
      const entry = markRaw(item);
      const { owner } = entry;
      if (loading.has(owner)) held.set(owner, put(held.get(owner) ?? [], entry));
      else if (fits(entry, others(owner))) list.value = put(list.value, entry);
      return () => {
        if (loading.has(owner)) held.set(owner, (held.get(owner) ?? []).filter(e => e !== entry));
        else if (list.value.includes(entry)) list.value = list.value.filter(e => e !== entry);
      };
    },
  };
}

// 组件开始(重新)加载：到 endLoad 为止它的登记都暂存，撤销旧的登记不起作用
export function beginLoad(owner: string): void {
  loading.add(owner);
}

// 组件加载完成：各表里它的登记换成这一次暂存的
export function endLoad(owner: string): void {
  loading.delete(owner);
  for (const swap of swaps) swap(owner);
}

// 页面组件建一张表，经自己提供的服务交给别的组件；同一个组件登记同一个 Vue 组件算同一项
export function createTable(): WindowTable {
  const store = newTable<TableEntry>({ same: (a, b) => a.component === b.component });
  const table: WindowTable = { get entries() { return store.entries; } };
  made.set(table, store);
  return table;
}

// 往页面组件建的表里登记一项；table 不是 createTable 建的时返回 null
export function addTo(table: unknown, item: TableEntry): (() => void) | null {
  return made.get(table)?.add(item) ?? null;
}
