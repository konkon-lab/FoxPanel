// 组件树里组合包那一层的推导和拖动落点(纯函数)：一段组件 id 排成「单个组件 / 组合包」各项，
// 组合包的位置以领头的组件为准、成员跟在后面；拖动以块为单位(一个组件，或一个组合包的全部成员)，子组件自己不能挪。

import type { ComponentGroup, ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { packLead } from '../../_shared/window/packs.ts';
import { dropsAfter, moveNear } from './values.ts';

// 树里的一个组合包
export interface PackNode {
  info: PackInfo;
  main: ComponentRow | null;   // 主组件那一行(它当标题行)；没有主组件时为 null(标题行是包名)
  rows: ComponentRow[];        // 标题行下面的各行：有主组件时是子组件，否则是全部成员
  all: ComponentRow[];         // 全部成员，领头的在最前，其余按包里的顺序；搜索后只有留着的成员，领头的不一定在里面
}

// 一段里的一项：单个组件，或一个组合包
export type TreeItem = { kind: 'row'; row: ComponentRow } | { kind: 'pack'; pack: PackNode };

// 组件 id → 它属于的组合包；领头的组件没装着的包不算
export type PackIndex = ReadonlyMap<string, PackInfo>;

export function indexPacks(packs: readonly PackInfo[], rows: readonly ComponentRow[]): PackIndex {
  const installed = new Set(rows.map(r => r.id));
  const index = new Map<string, PackInfo>();
  for (const p of packs) {
    const lead = packLead(p);
    if (lead === undefined || !installed.has(lead)) continue;
    for (const id of p.ids) if (installed.has(id)) index.set(id, p);
  }
  return index;
}

// 和 id 一起挪的那一块的领头：属于组合包时是包的领头，否则是它自己
export const leadOf = (id: string, index: PackIndex): string => {
  const p = index.get(id);
  return (p && packLead(p)) ?? id;
};

// 是不是跟着领头走的成员(自己不能挪)
export const isFollower = (id: string, index: PackIndex): boolean => leadOf(id, index) !== id;

// 和 id 一起挪的那一块：领头在最前，其余按包里的顺序；不属于组合包时只有它自己
export function unitOf(id: string, index: PackIndex): string[] {
  const p = index.get(id);
  if (!p) return [id];
  const lead = leadOf(id, index);
  return [lead, ...p.ids.filter(x => x !== lead && index.get(x) === p)];
}

// 一段组件 id 排成各项：没装的跳过；组合包排在领头的位置，跟着走的成员不看自己写在哪
export function itemsOf(ids: readonly string[], byId: ReadonlyMap<string, ComponentRow>, index: PackIndex): TreeItem[] {
  const items: TreeItem[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    const info = index.get(id);
    if (!info) {
      items.push({ kind: 'row', row });
      continue;
    }
    if (leadOf(id, index) !== id) continue;
    const all = unitOf(id, index).flatMap(x => byId.get(x) ?? []);
    const main = info.main === null ? null : row;
    items.push({ kind: 'pack', pack: { info, main, all, rows: main ? all.filter(r => r !== main) : all } });
  }
  return items;
}

// 一项的领头组件 id：组合包取包信息里的领头，和搜索后 all 里留着哪些成员无关
export const itemLead = (it: TreeItem): string => (it.kind === 'row' ? it.row.id : packLead(it.pack.info) ?? '');

// 各项里的全部组件，平铺
export const flatRows = (items: readonly TreeItem[]): ComponentRow[] => items.flatMap(it => (it.kind === 'row' ? [it.row] : it.pack.all));

// 搜索：单个组件按 match 留；组合包的标题(titled)或主组件匹配时整个留着，否则只留匹配的成员，一个都没有时不留
export function filterItems(items: readonly TreeItem[], match: (r: ComponentRow) => boolean, titled: (p: PackNode) => boolean): TreeItem[] {
  return items.flatMap((it): TreeItem[] => {
    if (it.kind === 'row') return match(it.row) ? [it] : [];
    const p = it.pack;
    if (titled(p) || (p.main && match(p.main))) return [it];
    const rows = p.rows.filter(match);
    return rows.length ? [{ kind: 'pack', pack: { ...p, rows, all: p.main ? [p.main, ...rows] : rows } }] : [];
  });
}

// 一个分组的成员 id 分成块：组合包的块在领头的位置，跟着走的成员不单独成块；别的 id(含没装的)各是一块
function blocksOf(ids: readonly string[], index: PackIndex): string[][] {
  return ids.flatMap(id => (isFollower(id, index) ? [] : [unitOf(id, index)]));
}

// 把 id 那一块移进分组 to(null = 顶层)，排在 before 那一块前面(没写或不在这个分组时排最后)；返回新的分组。
// id 是跟着领头走的成员、或 before 就在这一块里时不动，返回 null
export function moveUnit(groups: readonly ComponentGroup[], id: string, to: string | null, before: string | undefined, index: PackIndex): ComponentGroup[] | null {
  if (isFollower(id, index)) return null;
  const unit = unitOf(id, index);
  const anchor = before === undefined ? undefined : leadOf(before, index);
  if (anchor === id) return null;
  return groups.map(g => {
    const kept = g.ids.filter(x => !unit.includes(x));
    if (g.id !== to) return { ...g, ids: kept };
    const at = anchor === undefined ? -1 : kept.indexOf(anchor);
    kept.splice(at < 0 ? kept.length : at, 0, ...unit);
    return { ...g, ids: kept };
  });
}

// 同一个分组里把 id 那一块挪到 target 那一块旁边(往下拖落在后面，往上拖落在前面)；返回新的成员 id。
// id 是跟着领头走的成员、或两个在同一块里时不动，返回 null
export function reorderUnit(ids: readonly string[], id: string, target: string, index: PackIndex): string[] | null {
  const to = leadOf(target, index);
  if (isFollower(id, index) || to === id) return null;
  const blocks = blocksOf(ids, index);
  const order = moveNear(blocks.map(b => b[0] ?? ''), id, to);
  return order.flatMap(lead => blocks.find(b => b[0] === lead) ?? []);
}

// 拖 id 到 target 那一项上时落点线画在哪边：leads 是这一段各项的领头；自己那一项上不画
export function dropLine(leads: readonly string[], id: string, target: string): 'before' | 'after' | null {
  if (id === target) return null;
  return dropsAfter(leads, id, target) ? 'after' : 'before';
}
