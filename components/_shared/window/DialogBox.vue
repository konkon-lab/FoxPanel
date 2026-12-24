<!-- 小对话框：标题、正文(默认插槽)和底部靠右的一排按钮(actions 插槽)；外框和其余属性见 DialogFrame -->
<script setup lang="ts">
import DialogFrame from './DialogFrame.vue';

withDefaults(defineProps<{ title: string; width?: string }>(), { width: '440px' });
const show = defineModel<boolean>('show', { required: true });
</script>

<template>
  <dialog-frame v-model:show="show" :label="title" :width="width">
    <div class="box">
      <h2>{{ title }}</h2>
      <slot />
      <footer><slot name="actions" /></footer>
    </div>
  </dialog-frame>
</template>

<style scoped>
.box {
  padding: 20px 24px;
}
h2 {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
}
footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
</style>
