<!-- 「加载失败」页：标题行(新建分组、安装组件)；清单有误的文件夹逐条列出名字、原因和卸载(开发文件夹是移除)按钮 -->
<script setup lang="ts">
import { computed } from 'vue';
import { FolderPlus } from '@lucide/vue';
import { fox, store } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import { newGroup } from './comp-tree.ts';
import type { HeadAction } from './head-action.ts';
import { run } from './ops.ts';
import { select } from './selection.ts';
import PaneView from './PaneView.vue';
import Notice from '../../_shared/window/Notice.vue';

// 在顶层新建分组并打开它的分组页
async function addGroup(): Promise<void> {
  const key = await newGroup();
  if (key) select(key);
}
const actions = computed<HeadAction[]>(() => [{ title: t('cp.newGroup'), icon: FolderPlus, run: () => void addGroup() }]);

// 移除加载失败的文件夹；失败时错误显示在右栏上方
const remove = (folder: string): void => void run(fox.compRemoveBroken(folder));
</script>

<template>
  <pane-view :title="t('cp.groupTitle', { name: t('cp.group.broken') })" :actions="actions">
    <notice v-for="b in store.comps.broken" :key="b.folder" tone="error">
      <span class="grow"><b>{{ b.name }}</b> · {{ t('cp.brokenDesc') }}{{ b.errors.join('；') }}</span>
      <button type="button" class="link" @click="remove(b.folder)">{{ b.dev ? t('comp.removeDev') : t('comp.uninstall') }}</button>
    </notice>
  </pane-view>
</template>

<style scoped>
.grow {
  flex: 1;
}
</style>
