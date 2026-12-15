<!-- 组件详情里的「模型文件」一节(插槽 component-details)：只在本组件的详情里显示。两组模型的下载、取消和删除；
     模型无法加载的原因显示在最上方。主进程部分尚未提供状态时不显示 -->
<script setup lang="ts">
import { computed } from 'vue';
import { gb } from '../../_shared/window/model-files.ts';
import ModelFiles from '../../_shared/window/ModelFiles.vue';
import Notice from '../../_shared/window/Notice.vue';
import { MODELS } from './channels.ts';
import { t } from './i18n.ts';
import type { Pack } from './state.ts';
import { local, SELF, send } from './view.ts';

const props = defineProps<{ id: string }>();

const NAMES: Readonly<Record<Pack, { title: 'tl.speak' | 'tl.design'; desc: 'tl.speakDesc' | 'tl.designDesc' }>> = {
  speak: { title: 'tl.speak', desc: 'tl.speakDesc' },
  design: { title: 'tl.design', desc: 'tl.designDesc' },
};

const state = computed(() => (props.id === SELF ? local.value : null));
const packs = computed(() => (state.value?.packs ?? []).map(p => ({
  id: p.pack, title: t(NAMES[p.pack].title), desc: t(NAMES[p.pack].desc), total: p.total, have: p.have, ready: p.ready, removable: p.removable,
})));
const engineFault = computed(() => {
  const f = state.value?.engineFault ?? null;
  if (!f) return '';
  if (f.kind === 'other') return t('tl.engineFault', { text: f.text });
  // 无法加载的是合成模型且当前未使用节省显存的模型时，才提示更换模型
  const smaller = state.value?.engineFaultPack === 'speak' && state.value.size !== '0.6b';
  return t(smaller ? 'tl.lowMemorySmall' : 'tl.lowMemory', { free: gb(f.free, 1), need: gb(f.need, 1) });
});
const act = (action: 'download' | 'remove', pack: string): void => send(MODELS, { action, pack });
</script>

<template>
  <model-files
    v-if="state" :packs="packs" :downloading="state.downloading" :fault="state.downloadFault"
    @download="pack => act('download', pack)" @cancel="send(MODELS, { action: 'cancel' })" @remove="pack => act('remove', pack)"
  >
    <template #notice><notice v-if="engineFault" class="fault" tone="error">{{ engineFault }}</notice></template>
  </model-files>
</template>

<style scoped>
.fault {
  margin-bottom: 12px;
}
</style>
