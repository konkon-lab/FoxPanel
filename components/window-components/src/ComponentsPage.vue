<!-- 组件页：左边分组树，右边选中的组件、组合包(没有主组件的)、分组或「不能使用」页；安装确认和出错提示浮在右栏上方 -->
<script setup lang="ts">
import { computed } from 'vue';
import { store } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import { confirmInstall, pending } from './install.ts';
import { lastError } from './ops.ts';
import { selection } from './selection.ts';
import BrokenView from './BrokenView.vue';
import CompTree from './CompTree.vue';
import CompView from './CompView.vue';
import GroupView from './GroupView.vue';
import HeadBar from './HeadBar.vue';
import PackView from './PackView.vue';
import { findPack } from './comp-tree.ts';
import InstallFloat from '../../_shared/window/InstallFloat.vue';
import { BROKEN_KEY } from '../../_shared/window/unusable.ts';

const row = computed(() => store.comps.rows.find(r => r.id === selection.component) ?? null);
</script>

<template>
  <div class="comps">
    <comp-tree />
    <div class="right">
      <div class="float">
        <install-float :pending="pending" :error="lastError" @confirm="(ok: boolean) => void confirmInstall(ok)" @dismiss="lastError = ''" />
      </div>
      <!-- 一个组件的详情一个实例，未保存的草稿归该实例所有 -->
      <comp-view v-if="row" :key="row.id" :row="row" />
      <pack-view v-else-if="selection.group && findPack(selection.group)" :pack-key="selection.group" />
      <broken-view v-else-if="selection.group === BROKEN_KEY" />
      <group-view v-else-if="selection.group" :group-key="selection.group" />
      <div v-else class="view">
        <head-bar :title="t('comp.title')" :actions="[]" />
        <p class="meta empty">{{ t('cp.empty') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.comps {
  height: 100%;
  display: flex;
  min-height: 0;
}
.right {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* 右栏标题行(56px)下方居中 */
.float {
  position: absolute;
  top: 64px;
  left: 50%;
  z-index: 5;
  width: min(560px, calc(100% - 48px));
  transform: translateX(-50%);
}
.view {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.empty {
  margin: 48px auto;
}
</style>
