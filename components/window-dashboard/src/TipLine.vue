<!-- 标题旁的标语：一行文字，打开仪表盘时抽一句，点一下换一句 -->
<script setup lang="ts">
import { ref, watch } from 'vue';
import { t } from './i18n.ts';
import { pickTip, tips } from './tips.ts';

const text = ref('');

function next(): void {
  if (tips.value) text.value = pickTip(tips.value, text.value, Math.random);
}

watch(tips, next, { immediate: true });
</script>

<template>
  <button v-if="text" type="button" class="tip" :title="t('home.nextTip')" @click="next">
    <span class="line" aria-live="polite"><span :key="text" class="text">{{ text }}</span></span>
  </button>
</template>

<style scoped>
.tip {
  min-width: 0;
  max-width: 600px;
  margin: 0;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 14px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
}
.tip:hover {
  background: var(--surface);
}
.line {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.text {
  animation: tip-in 0.15s ease-out;
}
@keyframes tip-in {
  from {
    opacity: 0;
  }
}
</style>
