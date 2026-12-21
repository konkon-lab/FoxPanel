// 组件树的拖动状态：当前拖动项、悬停目标及放置时的处理；树的各段共用。

import { ref } from 'vue';
import { canPlace, dropOn, dropOnGroup, zoneAllowed, type Zone } from './comp-tree.ts';
import { dropLine, itemKey, type TreeGroup, type TreeRows } from './pack-tree.ts';

const ZONE_EDGE = 0.25;   // 分组标题上下各这么大的一段(占标题高度的比例)是「排在前面」「排在后面」，中间是「移进」

export const dragging = ref<string | null>(null);   // 当前拖动项的 key：组件 id(组合包为领头组件)，或分组的 key
export const over = ref<string | null>(null);       // 悬停目标项的 key
const zone = ref<Zone>('into');                     // 悬停在分组标题上时落在哪一段

// 开始拖组合包或分组：拖动的图是整块(标题行和下面的各行)
export function startBlock(key: string, e: DragEvent): void {
  dragging.value = key;
  const box = (e.currentTarget as HTMLElement).parentElement;
  if (box && e.dataTransfer) e.dataTransfer.setDragImage(box, e.offsetX, e.offsetY);
}

// 拖至 seg 段中 key 这一项(组件或组合包)时落点线的位置：同段内向下拖动置于其后，其余情况置于其前；放不进这一段时不绘制
export function lineOf(key: string, seg: TreeRows): 'before' | 'after' | null {
  const id = dragging.value;
  return id && over.value === key && canPlace(id, seg.key) ? dropLine(seg.items.map(itemKey), id, key) : null;
}

// 放到 seg 这一段的 target 上(组件 id；组合包里的组件代表整个包)
export function dropRow(target: string, seg: TreeRows): void {
  const id = dragging.value;
  endDrag();
  if (id && id !== target) dropOn(id, target, seg.key);
}

// 拖到分组标题上：记下落在标题的哪一段
export function overGroup(g: TreeGroup, e: DragEvent): void {
  over.value = g.key;
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const at = (e.clientY - box.top) / box.height;
  zone.value = at < ZONE_EDGE ? 'before' : at > 1 - ZONE_EDGE ? 'after' : 'into';
}

// 拖到分组 g 的标题上时显示哪一种落点；不能放时为 null
export function zoneOf(g: TreeGroup): Zone | null {
  const id = dragging.value;
  return id && over.value === g.key && zoneAllowed(id, g.key, zone.value) ? zone.value : null;
}

// 放到分组 g 的标题上
export function dropGroup(g: TreeGroup): void {
  const id = dragging.value;
  endDrag();
  if (id) dropOnGroup(id, g.key, zone.value);
}

export function endDrag(): void {
  dragging.value = over.value = null;
}
