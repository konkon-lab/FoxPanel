// 分组树(设置里的 groups)的改动(纯函数)：把一块挪到别处、新建、改名、移除分组。返回新的树，不改传入的。

import type { ComponentGroup, GroupItem } from '@konkon-lab/foxpanel-sdk';
import { GROUP_DEPTH, groupsIn, heightOf, isGroup, rewrite } from '../../../src/shared/groups.ts';

// 树里的一块：几个相邻的组件(单个组件，或组合包的全部成员、领头组件居首)，或一个分组
export type Block = { kind: 'rows'; ids: readonly string[] } | { kind: 'group'; id: string };

// 落点：near 的前面或后面
export interface Spot<T> {
  near: T;
  side: 'before' | 'after';
}

export const findGroup = (items: readonly GroupItem[], id: string): ComponentGroup | undefined => groupsIn(items).find(g => g.id === id);

// 分组在第几层(顶层的分组是 1)；没有这个分组时为 undefined
function levelOf(items: readonly GroupItem[], id: string, level = 1): number | undefined {
  for (const it of items) {
    if (!isGroup(it)) continue;
    if (it.id === id) return level;
    const inner = levelOf(it.items, id, level + 1);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

// 逐个分组改写：each 收到一个分组(里面的分组已改写过)，返回新的分组
function mapGroups(items: readonly GroupItem[], each: (g: ComponentGroup) => ComponentGroup): GroupItem[] {
  return items.map(it => (isGroup(it) ? each({ ...it, items: mapGroups(it.items, each) }) : it));
}

// 一项是否属于这一块
const within = (it: GroupItem, block: Block): boolean => (isGroup(it) ? block.kind === 'group' && it.id === block.id : block.kind === 'rows' && block.ids.includes(it));

// 两块是否是同一块(组件的两块有相同的组件即算)
function overlaps(a: Block, b: Block): boolean {
  if (a.kind === 'group') return b.kind === 'group' && a.id === b.id;
  return b.kind === 'rows' && a.ids.some(id => b.ids.includes(id));
}

// 这一块能否放进分组 to(null 表示顶层)：to 要存在；分组不能放进自己和自己里面的分组，放进去后不能超过 GROUP_DEPTH 层
export function fits(items: readonly GroupItem[], block: Block, to: string | null): boolean {
  if (block.kind === 'rows') return to === null || findGroup(items, to) !== undefined;
  const moving = findGroup(items, block.id);
  if (!moving) return false;
  if (to === null) return true;
  if (to === moving.id || findGroup(moving.items, to)) return false;
  const level = levelOf(items, to);
  return level !== undefined && level + heightOf(moving) <= GROUP_DEPTH;
}

// 将一块移入分组 to(null 表示顶层)的落点 spot 处；spot 为 null 或 near 不在该列表里时置于末尾。
// 不能放(见 fits)或 near 就是这一块时返回 null
export function move(items: readonly GroupItem[], block: Block, to: string | null, spot: Spot<Block> | null): GroupItem[] | null {
  if (!fits(items, block, to)) return null;
  if (spot && overlaps(spot.near, block)) return null;
  const taken: GroupItem[] = block.kind === 'rows' ? [...block.ids] : [findGroup(items, block.id)!];
  const rest = rewrite(items, list => list.filter(it => !within(it, block)));
  const put = (list: readonly GroupItem[]): GroupItem[] => {
    const at = spot ? list.flatMap((it, i) => (within(it, spot.near) ? [i] : [])) : [];
    const out = [...list];
    const first = at[0];
    out.splice(first === undefined ? out.length : spot?.side === 'after' ? (at.at(-1) ?? first) + 1 : first, 0, ...taken);
    return out;
  };
  return to === null ? put(rest) : mapGroups(rest, g => (g.id === to ? { ...g, items: put(g.items) } : g));
}

// 在分组 to(null 表示顶层)的末尾新建一个空分组；to 不存在或已在最深一层时返回 null
export function addGroup(items: readonly GroupItem[], group: ComponentGroup, to: string | null): GroupItem[] | null {
  if (to === null) return [...items, group];
  const level = levelOf(items, to);
  if (level === undefined || level >= GROUP_DEPTH) return null;
  return mapGroups(items, g => (g.id === to ? { ...g, items: [...g.items, group] } : g));
}

export const renamed = (items: readonly GroupItem[], id: string, name: string): GroupItem[] => mapGroups(items, g => (g.id === id ? { ...g, name } : g));

// 移除分组：里面的各项留在该分组原来的位置、并入上一层
export const dissolved = (items: readonly GroupItem[], id: string): GroupItem[] => rewrite(items, list => list.flatMap(it => (isGroup(it) && it.id === id ? it.items : [it])));
