<!-- 「不能使用」页：标题行(新建分组、安装组件)；每个不能使用的包一条提示，写明名称、版本、原因和处理办法。
     从 npm 装的包可打开市场页查看；npm 包和 zip 装的组件卸载前先确认，开发文件夹只移除登记，不询问 -->
<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { FolderPlus } from '@lucide/vue';
import { fox, locale, store, textOf } from '@konkon-lab/foxpanel-window';
import type { UnusableInstalled } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { brokenText, uninstallText } from './broken.ts';
import { newGroup, ROOT_KEY } from './comp-tree.ts';
import type { HeadAction } from './head-action.ts';
import { market } from './install.ts';
import { run } from './ops.ts';
import { select } from './selection.ts';
import PaneView from './PaneView.vue';
import AskDialog from '../../_shared/window/AskDialog.vue';
import Notice from '../../_shared/window/Notice.vue';

// 在顶层新建分组并打开它的分组页
async function addGroup(): Promise<void> {
  const key = await newGroup(ROOT_KEY);
  if (key) select(key);
}
const actions = computed<HeadAction[]>(() => [{ title: t('cp.newGroup'), icon: FolderPlus, run: () => void addGroup() }]);

// 移除不能使用的包；失败时错误显示在右栏上方
const remove = (u: UnusableInstalled): void => void run(fox.compRemoveUnusable(u.folder));

// 询问是否卸载的包；对话框关闭后保留，关闭动画期间仍显示它的文字
const asked = shallowRef<UnusableInstalled | null>(null);
const asking = ref(false);
function ask(u: UnusableInstalled): void {
  asked.value = u;
  asking.value = true;
}
</script>

<template>
  <pane-view :title="t('comp.unusable.title')" :actions="actions">
    <div class="list">
      <p class="meta lead">{{ t(store.comps.unusable.length ? 'cp.broken.kept' : 'cp.broken.none') }}</p>
      <notice v-for="u in store.comps.unusable" :key="u.folder" tone="error">
        <span class="text"><b>{{ textOf(u.name, locale) }}</b> {{ brokenText(u) }}</span>
        <button v-if="market && u.npm !== undefined" type="button" class="link" @click="market.open(u.npm)">{{ t('cp.broken.viewInMarket') }}</button>
        <button v-if="u.dev" type="button" class="link" :title="t('cp.broken.folderKept')" @click="remove(u)">{{ t('cp.broken.removeFolder') }}</button>
        <button v-else type="button" class="link" @click="ask(u)">{{ t('comp.uninstall') }}</button>
      </notice>
    </div>

    <template #dialogs>
      <ask-dialog
        v-if="asked" v-model:show="asking" :title="t('comp.uninstallConfirm', { name: textOf(asked.name, locale) })"
        :body="uninstallText(asked)" :ok="t('comp.uninstall')" danger @ok="remove(asked)"
      />
    </template>
  </pane-view>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.lead {
  margin: 0;
}
.text {
  flex: 1;
}
/* 提示行尾的按钮不随说明文字换行 */
.notice > .link {
  flex: none;
}
</style>
