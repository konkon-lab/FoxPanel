// 组件页的分组树(设置里的 groups)上的纯函数：层数上限、分组的 key、遍历、改写、分组的层数。主进程和组件页共用。

import type { ComponentGroup, GroupItem } from './public/components.ts';

export const GROUP_DEPTH = 3;   // 分组最多套几层(顶层的分组是第 1 层)

export const isGroup = (item: GroupItem): item is ComponentGroup => typeof item !== 'string';

// 分组的 key(设置里的 folded 和组件页的选中项用它)；组件 id 里没有冒号，和它不会重复
export const groupKey = (id: string): string => `u:${id}`;
export const isGroupKey = (key: string): boolean => key.startsWith('u:');

// 列表里各级的全部分组，按树里从上到下的顺序
export function groupsIn(items: readonly GroupItem[]): ComponentGroup[] {
  return items.flatMap(it => (isGroup(it) ? [it, ...groupsIn(it.items)] : []));
}

// 列表里各级的全部组件 id，按树里从上到下的顺序
export function idsIn(items: readonly GroupItem[]): string[] {
  return items.flatMap(it => (isGroup(it) ? idsIn(it.items) : [it]));
}

// 分组连同里面的分组一共几层：里面没有分组时是 1
export function heightOf(group: ComponentGroup): number {
  return 1 + Math.max(0, ...group.items.filter(isGroup).map(heightOf));
}

// 逐个列表改写整棵树：each 收到一个列表(顶层或某个分组的成员，里面的分组已改写过)，返回新的列表
export function rewrite(items: readonly GroupItem[], each: (list: GroupItem[]) => GroupItem[]): GroupItem[] {
  return each(items.map(it => (isGroup(it) ? { ...it, items: rewrite(it.items, each) } : it)));
}

// 两棵树是否相同
export const sameTree = (a: readonly GroupItem[], b: readonly GroupItem[]): boolean => JSON.stringify(a) === JSON.stringify(b);
