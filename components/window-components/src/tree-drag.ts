// 组件树的拖动状态：当前拖动项、悬停目标及放置时的处理；树的各段共用。

import { ref } from 'vue';
import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';
import { dropOn, type TreeRows } from './comp-tree.ts';
import { dropLine, itemLead } from './pack-tree.ts';

export const dragging = ref<string | null>(null);   // 当前拖动项的领头组件 id
export const draggingGroup = ref<string | null>(null);   // 正在拖的分组 key
export const over = ref<string | null>(null);       // 悬停目标的分组 key，或目标项的领头组件 id

// 将组件拖至 seg 段中领头为 lead 的项时落点线的位置：同段内向下拖动置于其后，其余情况置于其前
export function lineOf(lead: string, seg: TreeRows): 'before' | 'after' | null {
  const id = dragging.value;
  return id && over.value === lead ? dropLine(seg.items.map(itemLead), id, lead) : null;
}

// 放到 seg 这一段的组件 target 上
export function dropRow(target: ComponentRow, seg: TreeRows): void {
  const id = dragging.value;
  dragging.value = over.value = null;
  if (id && id !== target.id) dropOn(id, target, seg.key);
}

export function endDrag(): void {
  dragging.value = over.value = null;
}
