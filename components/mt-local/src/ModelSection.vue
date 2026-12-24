<!-- 组件详情里的「模型文件」一节：只在本组件的详情里显示。模型的下载、取消和删除；
     模型加载失败的原因显示在最上方；主进程部分尚未提供状态时不显示 -->
<script setup lang="ts">
import { computed } from 'vue';
import ModelFiles from '../../_shared/window/ModelFiles.vue';
import { t } from './i18n.ts';
import { IDLE_MINUTES } from './state.ts';
import { act, local, SELF } from './view.ts';

const props = defineProps<{ id: string }>();

const state = computed(() => (props.id === SELF ? local.value : null));
const packs = computed(() => (state.value?.library.packs ?? []).map(p => ({ ...p, title: t('ml.model'), desc: t('ml.modelDesc', { n: IDLE_MINUTES }) })));
const engineFault = computed(() => {
  const text = state.value?.engineFault ?? null;
  return text === null ? '' : t('ml.engineFault', { text });
});
</script>

<template>
  <model-files
    v-if="state" :packs="packs" :downloading="state.library.downloading" :fault="state.library.downloadFault" :engine-fault="engineFault" @op="act"
  />
</template>
