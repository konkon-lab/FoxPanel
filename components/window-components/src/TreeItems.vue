<!-- 组件树里一段(一个分组，或顶层)的各行：单个组件一行；组合包自成一层——标题行(三角、包的图标、主组件的名字和状态灯；
     没有主组件时是包名和组件数)和下面缩进的各组件行，左边一条细线。拖标题行是拖整个包，包里的组件行不能拖；
     拖放到包内任意一行均视为放到该包上，落点线绘制在整个包的上边或下边 -->
<script setup lang="ts">
import { computed } from 'vue';
import { ChevronRight, Package } from '@lucide/vue';
import { nav, openComponent, openGroup } from '@konkon-lab/foxpanel-window';
import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { nameOf, packFolded, packTitle, setFolded, type TreeRows } from './comp-tree.ts';
import { itemLead, type PackNode } from './pack-tree.ts';
import { dragging, draggingGroup, dropRow, endDrag, lineOf, over } from './tree-drag.ts';
import { packKey, packLead } from '../../_shared/window/packs.ts';

const props = defineProps<{ seg: TreeRows; top?: boolean }>();

// 正在拖动组件或分组：可拖动的行显示移动光标
const moving = computed(() => dragging.value !== null || draggingGroup.value !== null);

// 状态灯：出错为红色、在用为绿色、停用为灰色
const led = (r: ComponentRow): string => (r.error ? 'err' : r.active ? 'ok' : 'idle');

const keyOf = (p: PackNode): string => packKey(p.info.name);
// 点组合包的标题行：打开主组件，没有主组件时打开组合包页
function openPack(p: PackNode): void {
  if (p.main) openComponent(p.main.id);
  else openGroup(keyOf(p));
}
const packOn = (p: PackNode): boolean => (p.main ? nav.component === p.main.id : nav.group === keyOf(p));
// 开始拖组合包：拖动的图是整个包(标题行和下面的组件)
function startPack(p: PackNode, e: DragEvent): void {
  dragging.value = packLead(p.info) ?? null;
  const box = (e.currentTarget as HTMLElement).parentElement;
  if (box && e.dataTransfer) e.dataTransfer.setDragImage(box, e.offsetX, e.offsetY);
}
// 放到组合包上：视为放到该包上(任一可见成员均代表该包)
function dropPack(p: PackNode): void {
  const lead = p.all[0];
  if (lead) dropRow(lead, props.seg);
  else endDrag();
}
</script>

<template>
  <template v-for="it in seg.items" :key="itemLead(it)">
    <div
      v-if="it.kind === 'row'" class="node" :class="[{ top, moving, on: nav.component === it.row.id, off: !it.row.on, drag: dragging === it.row.id }, lineOf(it.row.id, seg)]"
      role="treeitem" tabindex="0" draggable="true" :aria-current="nav.component === it.row.id ? 'page' : undefined"
      @click="openComponent(it.row.id)" @keydown.enter="openComponent(it.row.id)"
      @dragstart.stop="dragging = it.row.id" @dragend="endDrag"
      @dragover.prevent.stop="over = it.row.id" @drop.prevent.stop="dropRow(it.row, seg)"
    >
      <span class="name">{{ nameOf(it.row) }}</span>
      <span class="led" :class="led(it.row)" aria-hidden="true" />
    </div>
    <div
      v-else class="pack" :class="[{ top, drag: dragging === itemLead(it) }, lineOf(itemLead(it), seg)]" role="group" :aria-label="packTitle(it.pack)"
      @dragover.prevent.stop="over = itemLead(it)" @drop.prevent.stop="dropPack(it.pack)"
    >
      <div
        class="node head" :class="{ moving, on: packOn(it.pack), off: it.pack.main ? !it.pack.main.on : false }"
        role="treeitem" tabindex="0" draggable="true" :aria-expanded="!packFolded(it.pack)" :aria-current="packOn(it.pack) ? 'page' : undefined"
        @click="openPack(it.pack)" @keydown.enter="openPack(it.pack)"
        @dragstart.stop="startPack(it.pack, $event)" @dragend="endDrag"
      >
        <button
          type="button" class="caret" :class="{ open: !packFolded(it.pack) }"
          :title="t(packFolded(it.pack) ? 'cp.unfold' : 'cp.fold', { name: packTitle(it.pack) })"
          :aria-label="t(packFolded(it.pack) ? 'cp.unfold' : 'cp.fold', { name: packTitle(it.pack) })"
          @click.stop="setFolded(keyOf(it.pack), !packFolded(it.pack))"
        >
          <chevron-right :size="14" />
        </button>
        <package class="box" :size="14" aria-hidden="true" />
        <span class="name">{{ packTitle(it.pack) }}</span>
        <span v-if="it.pack.main" class="led" :class="led(it.pack.main)" aria-hidden="true" />
        <span v-else class="count" :aria-label="t('cp.pack.count', { n: it.pack.rows.length })">{{ it.pack.rows.length }}</span>
      </div>
      <div v-if="!packFolded(it.pack)" class="kids">
        <div
          v-for="r in it.pack.rows" :key="r.id" class="node child" :class="{ on: nav.component === r.id, off: !r.on }"
          role="treeitem" tabindex="0" draggable="false" :aria-current="nav.component === r.id ? 'page' : undefined"
          @click="openComponent(r.id)" @keydown.enter="openComponent(r.id)"
        >
          <span class="name">{{ nameOf(r) }}</span>
          <span class="led" :class="led(r)" aria-hidden="true" />
        </div>
      </div>
    </div>
  </template>
</template>

<style scoped>
.node {
  position: relative;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 24px 0 50px;
  font-size: 14px;
  white-space: nowrap;
  cursor: pointer;
}
.node.top {
  padding-left: 30px;
}
.node:hover {
  background: var(--hover-bg);
}
.node.on {
  background: #e9eaee;
  color: var(--accent);
}
.node.off {
  color: var(--text-secondary);
}
.node.moving {
  cursor: move;
}
.node.drag,
.pack.drag {
  opacity: 0.5;
}
.pack {
  position: relative;
}
/* 标题行：三角占 24px，包的图标和分组里别的组件的名字左边对齐 */
.node.head {
  justify-content: flex-start;
  gap: 6px;
  padding-left: 26px;
}
.pack.top .node.head {
  padding-left: 6px;
}
.head .caret {
  margin-right: -6px;
}
.head .name {
  flex: 1;
  min-width: 0;
}
.box {
  flex: none;
  color: var(--text-secondary);
}
.node.on .box {
  color: var(--accent);
}
.count {
  flex: none;
  min-width: 10px;
  font-size: 12px;
  text-align: center;
  color: var(--text-secondary);
}
/* 包里的组件行：再缩进一层，左边的细线对着包的图标中间 */
.kids {
  position: relative;
}
.kids::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 57px;
  width: 1px;
  background: var(--line);
  pointer-events: none;
}
.pack.top .kids::before {
  left: 37px;
}
.node.child {
  padding-left: 70px;
}
.pack.top .node.child {
  padding-left: 50px;
}
.node.before::before,
.node.after::after,
.pack.before::before,
.pack.after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: var(--accent);
  pointer-events: none;
}
.node.before::before,
.pack.before::before {
  top: 0;
}
.node.after::after,
.pack.after::after {
  bottom: 0;
}
.caret {
  width: 24px;
  height: 24px;
  flex: none;
  display: inline-grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #a8abb2;
  cursor: pointer;
  transition: transform 0.15s;
}
.caret:hover {
  color: var(--text);
}
.caret.open {
  transform: rotate(90deg);
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.led {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: none;
}
.led.ok {
  background: #5fbf4a;
}
.led.idle {
  background: #909399;
  opacity: 0.5;
}
.led.err {
  background: #d14343;
}
@media (prefers-color-scheme: dark) {
  .node.on {
    background: #2a2d35;
  }
}
</style>
