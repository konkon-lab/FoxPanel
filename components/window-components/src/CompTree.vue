<!-- 组件页左栏：搜索；有不能使用的包时是「不能使用」和包的数量；组件树(各层的行在 TreeItems：组件、组合包、分组可交错，分组里面逐层缩进)。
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
      <div v-if="store.comps.unusable.length" class="broken">
        <div class="line" :class="{ on: selection.group === BROKEN_KEY }" role="treeitem" tabindex="0" @click="openGroup(BROKEN_KEY)" @keydown.enter="openGroup(BROKEN_KEY)">
          <span class="title">{{ t('comp.unusable.title') }}</span>
          <small class="count">{{ store.comps.unusable.length }}</small>
        </div>
      </div>
      <tree-items :seg="visibleRoot" />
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
/* 「不能使用」和它下方的分隔线；没有三角，左边留出三角的宽度 */
.broken::after {
  content: '';
  display: block;
  height: 1px;
  margin: 8px 12px;
  background: var(--line);
}
.line {
  height: 32px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 24px 0 32px;
  color: var(--error);
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
}
.line:hover {
  background: var(--hover-bg);
}
.line.on {
  background: var(--selected-bg);
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.count {
  min-width: 20px;
  height: 20px;
  flex: none;
  display: grid;
  place-items: center;
  padding: 0 6px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--error) 12%, transparent);
  font-size: 12px;
  font-weight: 600;
}
.none {
  padding: 12px 24px;
}
</style>
