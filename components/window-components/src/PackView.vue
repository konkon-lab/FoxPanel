<!-- 组合包页(没有主组件的组合包)：标题行(卸载组合包、安装组件)；包的信息一节(包名、版本、许可证、简介)；
     组件列表一节(名字、id、形式、开关，点名字打开它的详情) -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { Trash2 } from '@lucide/vue';
import { locale, textOf } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import { findPack, packName, packRows } from './comp-tree.ts';
import type { HeadAction } from './head-action.ts';
import { removePack } from './ops.ts';
import { select, selection } from './selection.ts';
import MemberRow from './MemberRow.vue';
import PackFacts from './PackFacts.vue';
import PackRemove from './PackRemove.vue';
import PaneView from './PaneView.vue';
import DetailSection from '../../_shared/window/DetailSection.vue';
import { hasProtected } from '../../_shared/window/protect.ts';

const props = defineProps<{ packKey: string }>();

// 组合包刚被卸载时为空
const pack = computed(() => findPack(props.packKey));
const rows = computed(() => (pack.value ? packRows(pack.value) : []));
const dev = computed(() => rows.value.some(r => r.dev));
const title = computed(() => t('cp.pack.heading', { name: pack.value ? packName(pack.value) : '' }));

const removing = ref(false);
const actions = computed<HeadAction[]>(() => [
  { title: t(dev.value ? 'cp.pack.removeDev' : 'cp.pack.uninstall'), icon: Trash2, disabled: !pack.value || hasProtected(rows.value), run: () => { removing.value = true; } },
]);
// 卸载整个组合包；失败时停留在当前页，错误显示于右栏上方
async function remove(): Promise<void> {
  const key = props.packKey;
  if (pack.value && await removePack(pack.value) && selection.group === key) select(null);
}
</script>

<template>
  <pane-view :title="title" :actions="actions">
    <template v-if="pack">
      <detail-section :title="t('cp.pack.info')" legend="PACK" tight>
        <template #body>
          <pack-facts :pack="pack" />
          <p v-if="pack.description" class="meta desc">{{ textOf(pack.description, locale) }}</p>
        </template>
      </detail-section>

      <detail-section :title="t('cp.pack.members')" :legend="rows.length" tight>
        <template #body>
          <div class="list">
            <member-row v-for="r in rows" :key="r.id" :row="r" />
          </div>
        </template>
      </detail-section>
    </template>

    <template #dialogs>
      <pack-remove v-if="pack" v-model:show="removing" :pack="pack" @ok="remove" />
    </template>
  </pane-view>
</template>

<style scoped>
.desc {
  margin: 12px 0 0;
}
.list {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
}
</style>
