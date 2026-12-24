<!-- 名称旁的小标签(22px 高)：类别、数量，或用色调 tone 表示的情况——ok 正常、live 正在进行、idle 空闲、warn 注意、bad 出错；没有色调时为正文色 -->
<script setup lang="ts">
defineProps<{ tone?: 'ok' | 'live' | 'idle' | 'warn' | 'bad' | undefined }>();
</script>

<template>
  <span class="tag" :class="tone"><slot /></span>
</template>

<style scoped>
.tag {
  height: 22px;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: 4px;
  background: var(--hover-bg);
  font-size: 12px;
  font-weight: 400;
  white-space: nowrap;
}
.ok {
  background: var(--success-soft);
  color: var(--success);
}
/* 文字混入两成正文色：日间、夜间对比度均不低于 4.5:1 */
.live {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: color-mix(in srgb, var(--accent) 80%, var(--text));
}
.idle {
  background: var(--track);
  color: var(--text-secondary);
}
.warn {
  background: var(--warning-bg);
  color: var(--warning);
}
.bad {
  background: color-mix(in srgb, var(--error) 12%, transparent);
  color: var(--error);
}
</style>
