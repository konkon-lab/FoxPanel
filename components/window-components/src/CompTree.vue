<!-- 组件页左栏：搜索 + 组件树(分组，下面是不在分组里的组件；各段里的行在 TreeItems)。点分组标题打开分组页，点三角只在树里展开收起(不改默认折叠)；
     组件行带状态灯；拖到组件上调顺序或换分组，拖到分组标题上移进这个分组，拖到空白处移到顶层；
     拖动分组标题调整分组顺序(落点位于标题上半部时置于其前，下半部时置于其后)。
     拖动样式：拖分组时连同下面的组件一起拖，落点是一条 1 像素的强调色线，移进分组时分组名变成强调色底 -->
<script setup lang="ts">
import { ref } from 'vue';
import { ChevronRight, Search } from '@lucide/vue';
import { nav, openGroup, store } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import { BROKEN_KEY, findGroup, moveGroup, moveTo, query, resetFolded, root, ROOT_KEY, setFolded, visibleRoot, visibleTree, type TreeGroup } from './comp-tree.ts';
import { dragging, draggingGroup, endDrag, over } from './tree-drag.ts';
import TreeItems from './TreeItems.vue';

const after = ref(false);   // 拖动分组时落点位于目标标题下半部(置于其后)

resetFolded();

// 开始拖分组：拖动的图是整个分组(标题和下面的组件)
function startGroup(g: TreeGroup, e: DragEvent): void {
  draggingGroup.value = g.key;
  const box = (e.currentTarget as HTMLElement).parentElement;
  if (box && e.dataTransfer) e.dataTransfer.setDragImage(box, e.offsetX, e.offsetY);
}
function endGroup(): void {
  draggingGroup.value = over.value = null;
}

// 拖分组到别的分组标题上时落点线画在哪边
function groupLine(g: TreeGroup): 'before' | 'after' | null {
  if (over.value !== g.key || !draggingGroup.value || draggingGroup.value === g.key) return null;
  return after.value ? 'after' : 'before';
}

// 拖到分组标题上：记下落点在上半还是下半
function overGroup(g: TreeGroup, e: DragEvent): void {
  over.value = g.key;
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  after.value = e.clientY > box.top + box.height / 2;
}
function dropGroup(g: TreeGroup): void {
  const id = dragging.value;
  const key = draggingGroup.value;
  endDrag();
  draggingGroup.value = null;
  if (key) {
    if (key === g.key) return;
    const keys = visibleTree.value.map(x => x.key).filter(k => k !== key);
    moveGroup(key, after.value ? keys[keys.indexOf(g.key) + 1] ?? null : g.key);
    return;
  }
  if (id && !isIn(id, g.key)) moveTo(id, g.key);
}
// 组件是否已在该分组里：按搜索过滤之前的成员判断
const isIn = (id: string, key: string): boolean => findGroup(key)?.rows.some(r => r.id === id) ?? false;
// 拖到树的空白处：组件移到顶层
function dropRoot(): void {
  const id = dragging.value;
  endDrag();
  if (id && !root.value.rows.some(r => r.id === id)) moveTo(id, ROOT_KEY);
}
</script>

<template>
  <aside class="aside" :aria-label="t('comp.title')" @dragover.prevent @drop.prevent="dropRoot">
    <label class="search">
      <search :size="14" aria-hidden="true" />
      <input v-model="query" type="search" :placeholder="t('cp.search')" :aria-label="t('cp.search')">
    </label>
    <div role="tree" :aria-label="t('comp.title')" :class="{ dragging: dragging || draggingGroup }">
      <div
        v-for="g in visibleTree" :key="g.key" class="branch" role="group" :aria-label="g.title"
        :class="[groupLine(g), { drag: draggingGroup === g.key }]"
      >
        <div
          class="group" role="treeitem" tabindex="0" draggable="true"
          :class="{ on: nav.group === g.key, inner: over === g.key && dragging !== null && !isIn(dragging, g.key) }"
          :aria-expanded="!g.folded" :aria-current="nav.group === g.key ? 'page' : undefined"
          @click="openGroup(g.key)" @keydown.enter="openGroup(g.key)"
          @dragstart="startGroup(g, $event)" @dragend="endGroup"
          @dragover.prevent.stop="overGroup(g, $event)" @dragleave="over = null" @drop.prevent.stop="dropGroup(g)"
        >
          <button
            type="button" class="caret" :class="{ open: !g.folded }" :title="t(g.folded ? 'cp.unfold' : 'cp.fold', { name: g.title })"
            :aria-label="t(g.folded ? 'cp.unfold' : 'cp.fold', { name: g.title })" @click.stop="setFolded(g.key, !g.folded)"
          >
            <chevron-right :size="14" />
          </button>
          <span class="title">{{ t('cp.groupTitle', { name: g.title }) }}</span>
        </div>
        <tree-items v-if="!g.folded" :seg="g" />
      </div>
      <tree-items :seg="visibleRoot" top />
      <div v-if="store.comps.broken.length" role="group" :aria-label="t('cp.group.broken')">
        <div class="group" :class="{ on: nav.group === BROKEN_KEY }" role="treeitem" tabindex="0" @click="openGroup(BROKEN_KEY)" @keydown.enter="openGroup(BROKEN_KEY)">
          <span class="caret static" aria-hidden="true" />
          <span class="title">{{ t('cp.groupTitle', { name: t('cp.group.broken') }) }}</span>
        </div>
      </div>
      <p v-if="!visibleTree.length && !visibleRoot.rows.length" class="meta none">{{ t('cp.noMatch') }}</p>
    </div>
  </aside>
</template>

<style scoped>
.aside {
  width: 228px;
  flex: none;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: none;
  padding: 16px 0 24px;
  background: var(--surface);
  border-right: 1px solid var(--line);
}
.aside::-webkit-scrollbar {
  display: none;
}
.search {
  height: 36px;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 12px 4px;
  padding: 0 10px;
  border: 1px solid var(--control-border);
  border-radius: var(--radius);
  color: var(--text-secondary);
}
.search:focus-within {
  border-color: var(--accent);
}
.search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  padding: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
}
.group {
  height: 32px;
  display: flex;
  align-items: center;
  padding: 0 24px 0 8px;
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
}
.group:hover {
  background: var(--hover-bg);
}
.group.on {
  background: #e9eaee;
  color: var(--accent);
}
.branch {
  position: relative;
}
.branch.before::before,
.branch.after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: var(--accent);
  pointer-events: none;
}
.branch.before::before {
  top: 0;
}
.branch.after::after {
  bottom: 0;
}
.branch.drag {
  opacity: 0.5;
}
.group.inner .title {
  background: var(--accent);
  color: #ffffff;
}
.dragging .group {
  cursor: move;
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
.caret.static {
  cursor: default;
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.none {
  padding: 12px 24px;
}
@media (prefers-color-scheme: dark) {
  .group.on {
    background: #2a2d35;
  }
}
</style>
