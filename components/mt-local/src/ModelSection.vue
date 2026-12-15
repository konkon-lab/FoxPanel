<!-- 组件详情里的「模型文件」一节(插槽 component-details)：只在本组件的详情里显示。模型的下载、取消和删除；
     模型加载失败的原因显示在最上方；主进程部分尚未提供状态时不显示 -->
<script setup lang="ts">
import { computed } from 'vue';
import ModelFiles from '../../_shared/window/ModelFiles.vue';
import Notice from '../../_shared/window/Notice.vue';
import { t } from './i18n.ts';
import { act, local, SELF } from './view.ts';

const MODEL_ID = 'model';   // 唯一的一组模型文件

const props = defineProps<{ id: string }>();

const state = computed(() => (props.id === SELF ? local.value : null));
const packs = computed(() => {
  const s = state.value;
  return s ? [{ id: MODEL_ID, title: t('ml.model'), desc: t('ml.modelDesc'), total: s.total, have: s.have, ready: s.ready, removable: s.removable }] : [];
});
const engineFault = computed(() => {
  const text = state.value?.engineFault ?? null;
  return text === null ? '' : t('ml.engineFault', { text });
});
</script>

<template>
  <model-files
    v-if="state" :packs="packs" :downloading="state.downloading ? MODEL_ID : null" :fault="state.downloadFault"
    @download="act('download')" @cancel="act('cancel')" @remove="act('remove')"
  >
    <template #notice><notice v-if="engineFault" class="fault" tone="error">{{ engineFault }}</notice></template>
  </model-files>
</template>

<style scoped>
.fault {
  margin-bottom: 12px;
}
</style>
