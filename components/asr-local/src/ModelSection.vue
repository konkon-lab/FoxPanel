<!-- 组件详情里的「模型文件」一节：只在本组件的详情里显示。各档位模型的下载、取消和删除，设置中所选的档位排在最前；
     识别线程不可用的原因显示在最上方。主进程部分尚未提供状态时不显示 -->
<script setup lang="ts">
import { computed } from 'vue';
import ModelFiles from '../../_shared/window/ModelFiles.vue';
import { t } from './i18n.ts';
import { isTier, type Tier } from './models.ts';
import { act, local, SELF } from './view.ts';

const props = defineProps<{ id: string }>();

type Key = Parameters<typeof t>[0];
// 各档位的名称和内存占用
const NAMES: Readonly<Record<Tier, { title: Key; desc: Key }>> = {
  instant: { title: 'al.instant', desc: 'al.instantDesc' },
  accurate: { title: 'al.accurate', desc: 'al.accurateDesc' },
  best: { title: 'al.best', desc: 'al.bestDesc' },
};

const state = computed(() => (props.id === SELF ? local.value : null));
const packs = computed(() => {
  const s = state.value;
  if (!s) return [];
  const chosen = s.packs.filter(p => p.pack === s.tier);
  return [...chosen, ...s.packs.filter(p => p.pack !== s.tier)].map(p => ({
    id: p.pack, title: t(NAMES[p.pack].title), desc: t(NAMES[p.pack].desc), total: p.total, have: p.have, ready: p.ready, removable: p.removable,
  }));
});
const engineFault = computed(() => (state.value?.engineFault ? t('al.engineFault', { text: state.value.engineFault }) : ''));
function send(action: 'download' | 'remove', pack: string): void {
  if (isTier(pack)) act({ action, pack });
}
</script>

<template>
  <model-files
    v-if="state" :packs="packs" :downloading="state.downloading" :fault="state.downloadFault" :engine-fault="engineFault"
    @download="pack => send('download', pack)" @cancel="act({ action: 'cancel' })" @remove="pack => send('remove', pack)"
  />
</template>
