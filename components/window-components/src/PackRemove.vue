<!-- 卸载组合包的确认框：列出一并卸载的全部组件和各自开着没有；开发文件夹里的包是移除登记。确认后发 ok -->
<script setup lang="ts">
import { computed } from 'vue';
import type { PackInfo } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { nameOf, packName, packRows } from './comp-tree.ts';
import { isOn } from './ops.ts';
import AskDialog from '../../_shared/window/AskDialog.vue';

const props = defineProps<{ pack: PackInfo }>();
const show = defineModel<boolean>('show', { required: true });
const emit = defineEmits<{ ok: [] }>();

const rows = computed(() => packRows(props.pack));
const dev = computed(() => rows.value.some(r => r.dev));
const items = computed(() => rows.value.map(r => ({ label: nameOf(r), note: t(isOn(r) ? 'cp.pack.on' : 'cp.pack.off') })));
</script>

<template>
  <ask-dialog
    v-model:show="show" :title="t(dev ? 'cp.pack.removeDevTitle' : 'cp.pack.uninstallTitle', { name: packName(pack) })"
    :body="t(dev ? 'cp.pack.removeDevBody' : 'cp.pack.uninstallBody', { n: rows.length })" :items="items"
    :foot="t('cp.pack.uninstallFoot')" :ok="t(dev ? 'cp.pack.removeDev' : 'cp.pack.uninstall')" danger @ok="emit('ok')"
  />
</template>
