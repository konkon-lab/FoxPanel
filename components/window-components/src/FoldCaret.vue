<!-- 展开、收起的三角按钮：open 为真时朝下，name 是所展开的分组或组合包的名字(提示文字用)；点击由使用处处理 -->
<script setup lang="ts">
import { computed } from 'vue';
import { ChevronRight } from '@lucide/vue';
import { t } from './i18n.ts';

const props = defineProps<{ open: boolean; name: string }>();
const label = computed(() => t(props.open ? 'cp.fold' : 'cp.unfold', { name: props.name }));
</script>

<template>
  <button type="button" class="caret" :class="{ open }" :title="label" :aria-label="label">
    <chevron-right :size="14" />
  </button>
</template>

<style scoped>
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
  color: var(--icon-soft);
  cursor: pointer;
  transition: transform 0.15s;
}
.caret:hover {
  color: var(--text);
}
.caret.open {
  transform: rotate(90deg);
}
</style>
