// 组件树中组合包层级的推导与拖放落点计算(纯函数)：将一段组件 id 排列为「单个组件 / 组合包」各项，
// 组合包的位置以领头组件为准、成员紧随其后；拖动以块为单位(单个组件或组合包的全部成员)，子组件不可单独移动。

import type { ComponentGroup, ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { packLead } from '../../_shared/window/packs.ts';
import { dropsAfter, moveNear } from './values.ts';

// 树里的一个组合包
export interface PackNode {
  info: PackInfo;
  main: ComponentRow | null;   // 主组件所在行(作为标题行)；无主组件时为 null(标题行为包名)
  rows: ComponentRow[];        // 标题行下面的各行：有主组件时是子组件，否则是全部成员
  all: ComponentRow[];         // 全部成员，领头组件居首，其余按包内顺序；搜索后仅含保留的成员，领头组件未必包含在内
}

// 一段里的一项：单个组件，或一个组合包
export type TreeItem = { kind: 'row'; row: ComponentRow } | { kind: 'pack'; pack: PackNode };

// 组件 id → 所属组合包；领头组件未安装的组合包不计入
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

// 与 id 一同移动的块的领头组件：属于组合包时为包的领头组件，否则为其自身
export const leadOf = (id: string, index: PackIndex): string => {
  const p = index.get(id);
  return (p && packLead(p)) ?? id;
};

// 是否为随领头组件移动的成员(不可单独移动)
export const isFollower = (id: string, index: PackIndex): boolean => leadOf(id, index) !== id;

// 与 id 一同移动的块：领头组件居首，其余按包内顺序；不属于组合包时仅含其自身
export function unitOf(id: string, index: PackIndex): string[] {
  const p = index.get(id);
  if (!p) return [id];
  const lead = leadOf(id, index);
  return [lead, ...p.ids.filter(x => x !== lead && index.get(x) === p)];
}

// 将一段组件 id 排列为各项：跳过未安装的；组合包位于领头组件的位置，跟随成员不考虑其自身所在位置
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

// 一项的领头组件 id：组合包取包信息中的领头组件，与搜索后 all 中保留的成员无关
export const itemLead = (it: TreeItem): string => (it.kind === 'row' ? it.row.id : packLead(it.pack.info) ?? '');

// 各项里的全部组件，平铺
export const flatRows = (items: readonly TreeItem[]): ComponentRow[] => items.flatMap(it => (it.kind === 'row' ? [it.row] : it.pack.all));

// 搜索：单个组件按 match 保留；组合包标题(titled)或主组件匹配时整体保留，否则仅保留匹配的成员，无匹配成员时移除
export function filterItems(items: readonly TreeItem[], match: (r: ComponentRow) => boolean, titled: (p: PackNode) => boolean): TreeItem[] {
  return items.flatMap((it): TreeItem[] => {
    if (it.kind === 'row') return match(it.row) ? [it] : [];
    const p = it.pack;
    if (titled(p) || (p.main && match(p.main))) return [it];
    const rows = p.rows.filter(match);
    return rows.length ? [{ kind: 'pack', pack: { ...p, rows, all: p.main ? [p.main, ...rows] : rows } }] : [];
  });
}

// 将分组的成员 id 划分为块：组合包的块位于领头组件的位置，跟随成员不单独成块；其余 id(含未安装的)各自成块
function blocksOf(ids: readonly string[], index: PackIndex): string[][] {
  return ids.flatMap(id => (isFollower(id, index) ? [] : [unitOf(id, index)]));
}

// 将 id 所在块移入分组 to(null 表示顶层)，置于 before 所在块之前(未指定或不在该分组时置于末尾)；返回新的分组。
// id 为跟随成员或 before 位于同一块内时不做调整，返回 null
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

// 在同一分组内将 id 所在块移至 target 所在块相邻位置(向下拖动置于其后，向上拖动置于其前)；返回新的成员 id。
// id 为跟随成员或二者位于同一块内时不做调整，返回 null
export function reorderUnit(ids: readonly string[], id: string, target: string, index: PackIndex): string[] | null {
  const to = leadOf(target, index);
  if (isFollower(id, index) || to === id) return null;
  const blocks = blocksOf(ids, index);
  const order = moveNear(blocks.map(b => b[0] ?? ''), id, to);
  return order.flatMap(lead => blocks.find(b => b[0] === lead) ?? []);
}

// 将 id 拖至 target 项时落点线的位置：leads 为本段各项的领头组件；拖至自身所在项时不绘制
export function dropLine(leads: readonly string[], id: string, target: string): 'before' | 'after' | null {
  if (id === target) return null;
  return dropsAfter(leads, id, target) ? 'after' : 'before';
}
