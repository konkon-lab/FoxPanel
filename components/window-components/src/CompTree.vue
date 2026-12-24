<!-- 组件页左栏：搜索 + 组件树(各层的行在 TreeItems：组件、组合包、分组可交错，分组里面逐层缩进)，最后是「加载失败」。
     组件行带状态灯；组件、组合包、分组都能拖：拖到别的项上调顺序或换分组，拖到树的空白处移到顶层的最后 -->
<script setup lang="ts">
import { Search } from '@lucide/vue';
import { store } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import { moveTo, query, resetFolded, root, ROOT_KEY, visibleRoot } from './comp-tree.ts';
import { itemKey } from './pack-tree.ts';
import { openGroup, selection } from './selection.ts';
import { dragging, endDrag } from './tree-drag.ts';
import TreeItems from './TreeItems.vue';
import { BROKEN_KEY } from '../../_shared/window/unusable.ts';

resetFolded();

// 拖到树的空白处：移到顶层的最后；已在顶层的不动
function dropRoot(): void {
  const key = dragging.value;
  endDrag();
  if (key && !root.value.items.some(it => itemKey(it) === key)) moveTo(key, ROOT_KEY, null);
}
</script>

<template>
  <aside class="aside" :aria-label="t('comp.title')" @dragover.prevent @drop.prevent="dropRoot">
    <label class="search">
      <search :size="14" aria-hidden="true" />
      <input v-model="query" type="search" :placeholder="t('cp.search')" :aria-label="t('cp.search')">
    </label>
    <div role="tree" :aria-label="t('comp.title')">
      <tree-items :seg="visibleRoot" />
      <div v-if="store.comps.unusable.length" role="group" :aria-label="t('cp.group.broken')">
        <div class="group" :class="{ on: selection.group === BROKEN_KEY }" role="treeitem" tabindex="0" @click="openGroup(BROKEN_KEY)" @keydown.enter="openGroup(BROKEN_KEY)">
          <span class="title">{{ t('cp.groupTitle', { name: t('cp.group.broken') }) }}</span>
        </div>
      </div>
      <p v-if="!visibleRoot.items.length" class="meta none">{{ t('cp.noMatch') }}</p>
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
/* 「加载失败」的标题：没有三角，左边留出三角的宽度 */
.group {
  height: 32px;
  display: flex;
  align-items: center;
  padding: 0 24px 0 32px;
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
