<!-- 以 JSON 文本编辑设置值的对话框：打开时填入当前值；确定时可解析则提交(apply)并关闭，无法解析则提示格式非法 -->
<script setup lang="ts">
import { ref, watch } from 'vue';
import { NButton, NInput } from 'naive-ui';
import { t } from './i18n.ts';
import DialogBox from '../../_shared/window/DialogBox.vue';

// label = 设置项的名字；value = 当前的值
const props = defineProps<{ label: string; value: unknown }>();
const show = defineModel<boolean>('show', { required: true });
const emit = defineEmits<{ apply: [value: unknown] }>();

const text = ref('');
const bad = ref(false);   // 输入内容无法解析为 JSON
watch(show, open => {
  if (!open) return;
  text.value = JSON.stringify(props.value, null, 2);
  bad.value = false;
});

function apply(): void {
  try {
    emit('apply', JSON.parse(text.value) as unknown);
    show.value = false;
  } catch {
    bad.value = true;
  }
}
</script>

<template>
  <dialog-box v-model:show="show" :title="`${t('cp.editJson')} · ${label}`" width="520px" :auto-focus="false">
    <n-input v-model:value="text" type="textarea" class="text mono" :autosize="{ minRows: 4, maxRows: 16 }" :status="bad ? 'error' : 'success'" />
    <p v-if="bad" class="error">{{ t('cp.jsonError') }}</p>
    <template #actions>
      <n-button quaternary @click="show = false">{{ t('comp.cancel') }}</n-button>
      <n-button type="primary" @click="apply">{{ t('cp.apply') }}</n-button>
    </template>
  </dialog-box>
</template>

<style scoped>
.text {
  margin-top: 4px;
}
.error {
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--warning);
}
.mono,
.mono :deep(textarea) {
  font-family: Consolas, monospace;
  font-size: 12.5px;
}
</style>
