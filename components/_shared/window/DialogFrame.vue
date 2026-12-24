<!-- 对话框的外框：弹窗和其中的卡片(底色、边线、圆角、阴影)，内容放默认插槽，内边距和各行由使用处给出；
     label 是屏幕阅读器读出的名称，width 是卡片的宽度，窗口较窄时随之收窄。
     其余属性(auto-focus、mask-closable、close-on-esc、after-leave 等)均传给 n-modal。
     n-modal 里的第一个元素必须是 div：焦点锁只把 div 当成弹窗内容 -->
<script setup lang="ts">
import { NModal } from 'naive-ui';

defineProps<{ label: string; width: string }>();
const show = defineModel<boolean>('show', { required: true });
</script>

<template>
  <n-modal v-model:show="show">
    <div class="frame" role="dialog" aria-modal="true" :aria-label="label" :style="{ width }"><slot /></div>
  </n-modal>
</template>

<style scoped>
.frame {
  max-width: calc(100vw - 48px);
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 12px 32px rgba(17, 24, 39, 0.18);
}
</style>
