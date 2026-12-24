<!-- 成员列表里的一行：前面的插槽 lead(拖动柄、三角)，名字(点了打开)和小字，标签，形式，开关。
     传入 row 时表示组件(名称、id、形式、开关均取自 row)；未传入时表示标题行(title、sub)，点名字发 open。child 时缩进一层 -->
<script setup lang="ts">
import { computed } from 'vue';
import { NSwitch } from 'naive-ui';
import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';
import { nameOf } from './comp-tree.ts';
import { isOn, patch, switchPatch } from './ops.ts';
import { openComponent } from './selection.ts';
import { formName } from '../../_shared/window/i18n.ts';
import { isProtected } from '../../_shared/window/protect.ts';

const props = defineProps<{ row?: ComponentRow | undefined; title?: string; sub?: string; tag?: string; child?: boolean }>();
const emit = defineEmits<{ open: [] }>();

// 开关不可点击：保护名单里的组件；同类仅启用一个的组件在用时(换用同类的另一个，或在它的详情页停用)
const fixed = computed(() => props.row !== undefined && (isProtected(props.row.id) || (props.row.single !== undefined && isOn(props.row))));

function open(): void {
  if (props.row) openComponent(props.row.id);
  else emit('open');
}
</script>

<template>
  <div class="member" :class="{ child }">
    <slot name="lead" />
    <button type="button" class="who" @click="open">
      <b>{{ row ? nameOf(row) : title }}</b> <span class="meta">{{ row ? row.id : sub }}</span>
    </button>
    <span v-if="tag" class="tag">{{ tag }}</span>
    <template v-if="row">
      <span class="legend">{{ formName(row) }}</span>
      <n-switch :value="isOn(row)" :disabled="fixed" :aria-label="nameOf(row)" @update:value="(v: boolean) => patch(switchPatch(row!, v))" />
    </template>
  </div>
</template>

<style scoped>
.member {
  height: 52px;
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: -1px;
  padding: 0 16px;
  border-top: 1px solid var(--line);
}
.member:hover {
  background: var(--hover-bg);
}
.member.child {
  padding-left: 72px;
}
.who {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.who b {
  font-weight: 600;
}
.tag {
  height: 22px;
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 0 8px;
  border-radius: 4px;
  background: var(--hover-bg);
  font-size: 12px;
  white-space: nowrap;
}
/* 形式的标记 */
.legend {
  flex: none;
  font-family: Consolas, monospace;
  font-size: 10px;
  font-weight: 400;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
}
</style>
