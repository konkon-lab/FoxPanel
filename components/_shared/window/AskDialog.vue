<!-- 小对话框：确认一件事，或输入一行文字(input 不为 undefined 时显示输入框)；
     items 是正文下方逐行列出的条目(名字和右边的小字)，foot 是列表下面的一行小字 -->
<script setup lang="ts">
import { ref, watch } from 'vue';
import { NButton, NInput } from 'naive-ui';
import DialogBox from './DialogBox.vue';
import { t } from './i18n.ts';

const props = defineProps<{
  title: string; body?: string; input?: string; ok: string; danger?: boolean;
  items?: readonly { label: string; note?: string }[]; foot?: string;
}>();
const show = defineModel<boolean>('show', { required: true });
const emit = defineEmits<{ ok: [value: string] }>();

const text = ref('');
watch(show, v => { if (v) text.value = props.input ?? ''; });

function confirm(): void {
  show.value = false;
  emit('ok', text.value);
}
</script>

<template>
  <dialog-box v-model:show="show" :title="title" :auto-focus="input !== undefined">
    <p v-if="body">{{ body }}</p>
    <ul v-if="items?.length" class="items">
      <li v-for="(x, i) in items" :key="i"><span>{{ x.label }}</span><small v-if="x.note">{{ x.note }}</small></li>
    </ul>
    <p v-if="foot" class="foot">{{ foot }}</p>
    <n-input v-if="input !== undefined" v-model:value="text" :aria-label="title" @keydown.enter="confirm" />
    <template #actions>
      <n-button quaternary @click="show = false">{{ t('comp.cancel') }}</n-button>
      <n-button :type="danger ? 'error' : 'primary'" @click="confirm">{{ ok }}</n-button>
    </template>
  </dialog-box>
</template>

<style scoped>
p {
  margin: 0 0 16px;
  color: var(--text-secondary);
}
.items {
  max-height: 240px;
  overflow-y: auto;
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.items li {
  min-height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 12px;
}
.items li + li {
  border-top: 1px solid var(--line);
}
.items small,
.foot {
  font-size: 12px;
  color: var(--text-secondary);
}
.foot {
  margin: 0;
}
</style>
