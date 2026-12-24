<!-- 状态徽标：一行右侧的圆角小块，写出当前状态；绿 = 正常，灰 = 等待或停用，黄 = 注意 -->
<script setup lang="ts">
defineProps<{ tone: 'ok' | 'wait' | 'warn' }>();
</script>

<template>
  <span class="badge" :class="tone"><slot /></span>
</template>

<style scoped>
.badge {
  height: 24px;
  display: inline-flex;
  align-items: center;
  padding: 0 10px;
  border-radius: 12px;
  font-size: 12px;
  white-space: nowrap;
}
.ok {
  background: var(--success-soft);
  color: var(--success);
}
.wait {
  background: var(--track);
  color: var(--text-secondary);
}
.warn {
  background: var(--warning-bg);
  color: var(--warning);
}
</style>
