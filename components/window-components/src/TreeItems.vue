<!-- 组件树里一段(顶层，或一个分组)的各项，depth 是这一段的层数(顶层为 0)，每层缩进 20 像素。
     单个组件一行。组合包自成一层——标题行(三角、包的图标、主组件的名字和状态灯；没有主组件时是包名和组件数)和下面缩进的各组件行，
     左边一条细线；拖标题行是拖整个包，包里的组件行不能拖；拖放到包内任意一行均视为放到该包上，落点线绘制在整个包的上边或下边。
     分组是标题行(三角、「分组：名字」)和下面缩进一层的各项；点标题打开分组页，点三角只在树里展开收起(不改默认折叠)；
     拖标题行是拖整个分组。拖到分组标题上分三段：上四分之一排在它前面，中间移进它里面，下四分之一排在它后面(落点线画在整个分组的下边)。
     落点线从这一层的缩进处开始；移进分组时分组名变成强调色底；不能放的位置不显示落点 -->
<script setup lang="ts">
import { computed } from 'vue';
import { Package } from '@lucide/vue';
import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { nameOf, packFolded, packTitle, setFolded } from './comp-tree.ts';
import FoldCaret from './FoldCaret.vue';
import { itemKey, type PackNode, type TreeGroup, type TreeRows } from './pack-tree.ts';
import { openComponent, openGroup, selection } from './selection.ts';
import { dragging, dropGroup, dropRow, endDrag, lineOf, over, overGroup, startBlock, zoneOf } from './tree-drag.ts';
import { packKey } from '../../_shared/window/packs.ts';

const props = withDefaults(defineProps<{ seg: TreeRows; depth?: number }>(), { depth: 0 });

// 正在拖动：可拖动的行显示移动光标
const moving = computed(() => dragging.value !== null);

// 状态灯：出错为红色、在用为绿色、停用为灰色
const led = (r: ComponentRow): string => (r.error ? 'err' : r.active ? 'ok' : 'idle');

const keyOf = (p: PackNode): string => packKey(p.info.name);
// 点组合包的标题行：打开主组件，没有主组件时打开组合包页
function openPack(p: PackNode): void {
  if (p.main) openComponent(p.main.id);
  else openGroup(keyOf(p));
}
const packOn = (p: PackNode): boolean => (p.main ? selection.component === p.main.id : selection.group === keyOf(p));
// 放到组合包上：视为放到该包上(任一可见成员均代表该包)
function dropPack(p: PackNode): void {
  const lead = p.all[0];
  if (lead) dropRow(lead.id, props.seg);
  else endDrag();
}

// 拖到分组标题的上、下一段时落点线画在分组的哪边
function edgeOf(g: TreeGroup): 'before' | 'after' | null {
  const zone = zoneOf(g);
  return zone === 'into' ? null : zone;
}
</script>

<template>
  <div class="items" :style="{ '--depth': depth }">
    <template v-for="it in seg.items" :key="itemKey(it)">
      <div
        v-if="it.kind === 'row'" class="node" :class="[{ moving, on: selection.component === it.row.id, off: !it.row.on, drag: dragging === it.row.id }, lineOf(it.row.id, seg)]"
        role="treeitem" tabindex="0" draggable="true" :aria-current="selection.component === it.row.id ? 'page' : undefined"
        @click="openComponent(it.row.id)" @keydown.enter="openComponent(it.row.id)"
        @dragstart.stop="dragging = it.row.id" @dragend="endDrag"
        @dragover.prevent.stop="over = it.row.id" @drop.prevent.stop="dropRow(it.row.id, seg)"
      >
        <span class="name">{{ nameOf(it.row) }}</span>
        <span class="led" :class="led(it.row)" aria-hidden="true" />
      </div>
      <div
        v-else-if="it.kind === 'group'" class="branch" :class="[edgeOf(it.group), { drag: dragging === it.group.key }]"
        role="group" :aria-label="it.group.title"
      >
        <div
          class="group" role="treeitem" tabindex="0" draggable="true"
          :class="{ moving, on: selection.group === it.group.key, inner: zoneOf(it.group) === 'into' }"
          :aria-expanded="!it.group.folded" :aria-current="selection.group === it.group.key ? 'page' : undefined"
          @click="openGroup(it.group.key)" @keydown.enter="openGroup(it.group.key)"
          @dragstart.stop="startBlock(it.group.key, $event)" @dragend="endDrag"
          @dragover.prevent.stop="overGroup(it.group, $event)" @dragleave="over = null" @drop.prevent.stop="dropGroup(it.group)"
        >
          <fold-caret :open="!it.group.folded" :name="it.group.title" @click.stop="setFolded(it.group.key, !it.group.folded)" />
          <span class="title">{{ t('cp.groupTitle', { name: it.group.title }) }}</span>
        </div>
        <tree-items v-if="!it.group.folded" :seg="it.group" :depth="depth + 1" />
      </div>
      <div
        v-else class="pack" :class="[{ drag: dragging === itemKey(it) }, lineOf(itemKey(it), seg)]" role="group" :aria-label="packTitle(it.pack)"
        @dragover.prevent.stop="over = itemKey(it)" @drop.prevent.stop="dropPack(it.pack)"
      >
        <div
          class="node head" :class="{ moving, on: packOn(it.pack), off: it.pack.main ? !it.pack.main.on : false }"
          role="treeitem" tabindex="0" draggable="true" :aria-expanded="!packFolded(it.pack)" :aria-current="packOn(it.pack) ? 'page' : undefined"
          @click="openPack(it.pack)" @keydown.enter="openPack(it.pack)"
          @dragstart.stop="startBlock(it.pack.info.lead, $event)" @dragend="endDrag"
        >
          <fold-caret class="fold" :open="!packFolded(it.pack)" :name="packTitle(it.pack)" @click.stop="setFolded(keyOf(it.pack), !packFolded(it.pack))" />
          <package class="box" :size="14" aria-hidden="true" />
          <span class="name">{{ packTitle(it.pack) }}</span>
          <span v-if="it.pack.main" class="led" :class="led(it.pack.main)" aria-hidden="true" />
          <span v-else class="count" :aria-label="t('cp.pack.count', { n: it.pack.rows.length })">{{ it.pack.rows.length }}</span>
        </div>
        <div v-if="!packFolded(it.pack)" class="kids">
          <div
            v-for="r in it.pack.rows" :key="r.id" class="node child" :class="{ on: selection.component === r.id, off: !r.on }"
            role="treeitem" tabindex="0" draggable="false" :aria-current="selection.component === r.id ? 'page' : undefined"
            @click="openComponent(r.id)" @keydown.enter="openComponent(r.id)"
          >
            <span class="name">{{ nameOf(r) }}</span>
            <span class="led" :class="led(r)" aria-hidden="true" />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* 各行左边的留白 = 这种行在顶层的留白 + 层数 × 20px */
.items {
  --indent: calc(var(--depth) * 20px);
}
.node {
  position: relative;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 24px 0 calc(30px + var(--indent));
  font-size: 14px;
  white-space: nowrap;
  cursor: pointer;
}
.node:hover,
.group:hover {
  background: var(--hover-bg);
}
.node.on,
.group.on {
  background: #e9eaee;
  color: var(--accent);
}
.node.off {
  color: var(--text-secondary);
}
.node.moving,
.group.moving {
  cursor: move;
}
.node.drag,
.pack.drag,
.branch.drag {
  opacity: 0.5;
}
.pack,
.branch {
  position: relative;
}
.group {
  height: 32px;
  display: flex;
  align-items: center;
  padding: 0 24px 0 calc(8px + var(--indent));
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
}
.title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.group.inner .title {
  margin-left: -6px;
  padding: 0 6px;
  border-radius: 4px;
  background: var(--accent);
  color: #ffffff;
}
/* 组合包的标题行：三角占 24px，包的图标和同一层别的组件的名字左边对齐 */
.node.head {
  justify-content: flex-start;
  gap: 6px;
  padding-left: calc(6px + var(--indent));
}
.head .fold {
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
  left: calc(37px + var(--indent));
  width: 1px;
  background: var(--line);
  pointer-events: none;
}
.node.child {
  padding-left: calc(50px + var(--indent));
}
.node.before::before,
.node.after::after,
.pack.before::before,
.pack.after::after,
.branch.before::before,
.branch.after::after {
  content: '';
  position: absolute;
  left: calc(8px + var(--indent));
  right: 0;
  height: 1px;
  background: var(--accent);
  pointer-events: none;
}
.node.before::before,
.pack.before::before,
.branch.before::before {
  top: 0;
}
.node.after::after,
.pack.after::after,
.branch.after::after {
  bottom: 0;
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
  .node.on,
  .group.on {
    background: #2a2d35;
  }
}
</style>
