// 组件树各层的推导(纯函数)：将一个列表(顶层或某个分组的成员)排列为「单个组件 / 组合包 / 分组」各项，分组里面逐层往下；
// 组合包的位置以领头组件为准、成员紧随其后，拖动以块为单位(单个组件或组合包的全部成员)，子组件不可单独移动。

import type { ComponentGroup, ComponentRow, GroupItem, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { isGroup } from '../../../src/shared/groups.ts';
import { dropsAfter } from './values.ts';

// 树里的一个组合包
export interface PackNode {
  info: PackInfo;
  main: ComponentRow | null;   // 主组件所在行(作为标题行)；无主组件时为 null(标题行为包名)
  rows: ComponentRow[];        // 标题行下面的各行：有主组件时是子组件，否则是全部成员
  all: ComponentRow[];         // 全部成员，领头组件居首，其余按包内顺序；搜索后仅含保留的成员，领头组件未必包含在内
}

// 树里的一段：顶层，或一个分组
export interface TreeRows {
  key: string;
  items: TreeItem[];      // 这一段的各项：单个组件、组合包或分组
  rows: ComponentRow[];   // 直接在这一段里的组件(含组合包的成员)，不含分组里的
}

// 树里的一个分组
export interface TreeGroup extends TreeRows {
  title: string;
  group: ComponentGroup;    // 设置里的这个分组
  depth: number;            // 第几层，顶层的分组是 1
  parent: string | null;    // 上级分组的 key；顶层的分组为 null
  all: ComponentRow[];      // 连同各级分组里的全部组件
  folded: boolean;          // 组件树里是否收起着
  defaultFolded: boolean;   // 打开组件页时是否收起(分组设置里的「默认折叠」)
}

// 一段里的一项
export type TreeItem = { kind: 'row'; row: ComponentRow } | { kind: 'pack'; pack: PackNode } | { kind: 'group'; group: TreeGroup };

// 分组在树里的 key(selection.group 和设置里的 folded 用它)；组件 id 里没有冒号，和它不会重复
export const groupKey = (id: string): string => `u:${id}`;
export const isGroupKey = (key: string): boolean => key.startsWith('u:');

// 各分组的折叠：shown 是组件树里点过的(key → 是否收起)，saved 是设置里默认折叠的 key
export interface Folds {
  shown: Readonly<Record<string, boolean>>;
  saved: ReadonlySet<string>;
}

// 组件 id → 所属组合包；领头组件未安装的组合包不计入
export type PackIndex = ReadonlyMap<string, PackInfo>;

export function indexPacks(packs: readonly PackInfo[], rows: readonly ComponentRow[]): PackIndex {
  const installed = new Set(rows.map(r => r.id));
  const index = new Map<string, PackInfo>();
  for (const p of packs) {
    if (!installed.has(p.lead)) continue;
    for (const id of p.ids) if (installed.has(id)) index.set(id, p);
  }
  return index;
}

// 与 id 一同移动的块的领头组件：属于组合包时为包的领头组件，否则为其自身
export const leadOf = (id: string, index: PackIndex): string => index.get(id)?.lead ?? id;

// 是否为随领头组件移动的成员(不可单独移动)
export const isFollower = (id: string, index: PackIndex): boolean => leadOf(id, index) !== id;

// 与 id 一同移动的块：领头组件居首，其余按包内顺序；不属于组合包时仅含其自身
export function unitOf(id: string, index: PackIndex): string[] {
  const p = index.get(id);
  if (!p) return [id];
  const lead = leadOf(id, index);
  return [lead, ...p.ids.filter(x => x !== lead && index.get(x) === p)];
}

// 将一个列表排列为各项：跳过未安装的组件；组合包位于领头组件的位置，跟随成员不考虑其自身所在位置；
// 分组里面逐层往下。parent、depth 是这个列表里的分组的上级 key 和层数
export function itemsOf(
  list: readonly GroupItem[], byId: ReadonlyMap<string, ComponentRow>, index: PackIndex, folds: Folds,
  parent: string | null = null, depth = 1,
): TreeItem[] {
  const items: TreeItem[] = [];
  for (const it of list) {
    if (isGroup(it)) {
      const key = groupKey(it.id);
      const inner = itemsOf(it.items, byId, index, folds, key, depth + 1);
      const defaultFolded = folds.saved.has(key);
      items.push({ kind: 'group', group: {
        key, title: it.name, group: it, depth, parent, items: inner, rows: flatRows(inner), all: deepRows(inner),
        folded: folds.shown[key] ?? defaultFolded, defaultFolded,
      } });
      continue;
    }
    const row = byId.get(it);
    if (!row) continue;
    const info = index.get(it);
    if (!info) {
      items.push({ kind: 'row', row });
      continue;
    }
    if (leadOf(it, index) !== it) continue;
    const all = unitOf(it, index).flatMap(x => byId.get(x) ?? []);
    const main = info.main === null ? null : row;
    items.push({ kind: 'pack', pack: { info, main, all, rows: main ? all.filter(r => r !== main) : all } });
  }
  return items;
}

// 一项在所在段里的 key：单个组件是它的 id，组合包是包信息中的领头组件(与搜索后 all 中保留的成员无关)，分组是分组的 key
export function itemKey(it: TreeItem): string {
  if (it.kind === 'row') return it.row.id;
  return it.kind === 'pack' ? it.pack.info.lead : it.group.key;
}

// 各项里直接列着的组件(含组合包的成员)，不含分组里的
export function flatRows(items: readonly TreeItem[]): ComponentRow[] {
  return items.flatMap(it => {
    if (it.kind === 'row') return [it.row];
    return it.kind === 'pack' ? it.pack.all : [];
  });
}

// 各项里的全部组件，连同各级分组里的
export const deepRows = (items: readonly TreeItem[]): ComponentRow[] => items.flatMap(it => (it.kind === 'group' ? it.group.all : flatRows([it])));

// 各项里各级的全部分组，按树里从上到下的顺序
export const groupsOf = (items: readonly TreeItem[]): TreeGroup[] => items.flatMap(it => (it.kind === 'group' ? [it.group, ...groupsOf(it.group.items)] : []));

// 搜索的条件：match 判断单个组件，titled 判断组合包的标题，named 判断分组的名字
export interface Search {
  match: (r: ComponentRow) => boolean;
  titled: (p: PackNode) => boolean;
  named: (g: TreeGroup) => boolean;
}

// 搜索：单个组件按 match 保留；组合包标题或主组件匹配时整体保留，否则仅保留匹配的成员，无匹配成员时移除；
// 分组里面逐层过滤，里面有保留的项或名字匹配时保留，并展开
export function filterItems(items: readonly TreeItem[], search: Search): TreeItem[] {
  return items.flatMap((it): TreeItem[] => {
    if (it.kind === 'row') return search.match(it.row) ? [it] : [];
    if (it.kind === 'group') {
      const inner = filterItems(it.group.items, search);
      if (!inner.length && !search.named(it.group)) return [];
      return [{ kind: 'group', group: { ...it.group, folded: false, items: inner, rows: flatRows(inner), all: deepRows(inner) } }];
    }
    const p = it.pack;
    if (search.titled(p) || (p.main && search.match(p.main))) return [it];
    const rows = p.rows.filter(search.match);
    return rows.length ? [{ kind: 'pack', pack: { ...p, rows, all: p.main ? [p.main, ...rows] : rows } }] : [];
  });
}

// 将 key 这一项拖至 target 项时落点线的位置：keys 为目标所在段各项的 key；同段内向下拖动置于其后，其余情况置于其前；
// 拖至自身所在项时不绘制
export function dropLine(keys: readonly string[], key: string, target: string): 'before' | 'after' | null {
  if (key === target) return null;
  return dropsAfter(keys, key, target) ? 'after' : 'before';
}
