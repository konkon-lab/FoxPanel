<!-- 组件详情里的「模型文件」一节(插槽 component-details)：只在本组件的详情里显示。各组识别模型的下载、取消和删除，
     设置中所选的模型组排在最前；识别运行库不可用的原因显示在最上方。主进程部分尚未提供状态时不显示 -->
<script setup lang="ts">
import { computed } from 'vue';
import ModelFiles from '../../_shared/window/ModelFiles.vue';
import Notice from '../../_shared/window/Notice.vue';
import { MODELS } from './channels.ts';
import { t } from './i18n.ts';
import type { Pack } from './ocr-models.ts';
import { local, SELF, send } from './view.ts';

const props = defineProps<{ id: string }>();

type Key = Parameters<typeof t>[0];
// 各组的名称和适用场景
const NAMES: Readonly<Record<Pack, { title: Key; desc: Key }>> = {
  standard: { title: 'st.standard', desc: 'st.generalDesc' },
  accurate: { title: 'st.accurate', desc: 'st.generalDesc' },
  korean: { title: 'st.korean', desc: 'st.scriptDesc' },
  eslav: { title: 'st.eslav', desc: 'st.scriptDesc' },
  cyrillic: { title: 'st.cyrillic', desc: 'st.scriptDesc' },
  arabic: { title: 'st.arabic', desc: 'st.scriptDesc' },
  greek: { title: 'st.greek', desc: 'st.scriptDesc' },
  thai: { title: 'st.thai', desc: 'st.scriptDesc' },
};

const state = computed(() => (props.id === SELF ? local.value : null));
const packs = computed(() => {
  const s = state.value;
  if (!s) return [];
  const chosen = s.packs.filter(p => p.pack === s.reader);
  return [...chosen, ...s.packs.filter(p => p.pack !== s.reader)].map(p => ({
    id: p.pack, title: t(NAMES[p.pack].title), desc: t(NAMES[p.pack].desc), total: p.total, have: p.have, ready: p.ready, removable: p.removable,
  }));
});
const engineFault = computed(() => (state.value?.engineFault ? t('st.engineFault', { text: state.value.engineFault }) : ''));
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
