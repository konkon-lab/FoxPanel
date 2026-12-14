// 组件树里拖组件的状态：正在拖的那一项、拖到了谁上面，和放下时做的事；树的各段共用。

import { ref } from 'vue';
import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';
import { dropOn, type TreeRows } from './comp-tree.ts';
import { dropLine, itemLead } from './pack-tree.ts';

export const dragging = ref<string | null>(null);   // 正在拖的那一项领头的组件 id
export const draggingGroup = ref<string | null>(null);   // 正在拖的分组 key
export const over = ref<string | null>(null);       // 拖到上面的分组 key，或那一项领头的组件 id

// 拖组件到 seg 这一段里领头是 lead 的那一项上时落点线画在哪边：同一段里往下拖落在它后面，其余落在它前面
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
