<!-- 「更新与关于」里的版本一行：FoxPanel 和版本号；右边更新状态和按钮(检查更新 / 下载更新 / 重启并安装)，状态与徽标、按钮的对应关系见 update-view.ts -->
<script setup lang="ts">
import { computed } from 'vue';
import { NButton } from 'naive-ui';
import { fox, store } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import SettingLine from './SettingLine.vue';
import { badgeOf, buttonOf } from './update-view.ts';
import StatusBadge from '../../_shared/window/StatusBadge.vue';

// 徽标的文字、色调和鼠标悬停的提示(失败的原因)
const badge = computed<{ text: string; tone: 'ok' | 'wait' | 'warn'; title: string | undefined } | null>(() => {
  const u = store.update;
  const b = badgeOf(u);
  return b && { text: t(b.key, b.params), tone: b.tone, title: u.state === 'error' ? u.message : undefined };
});
const button = computed(() => buttonOf(store.update.state));
function onButton(): void {
  void fox[button.value.action]();
}
</script>

<template>
  <setting-line label="FoxPanel" :desc="t('upd.version', { v: store.version })">
    <span class="acts">
      <status-badge v-if="badge" :tone="badge.tone" :title="badge.title">{{ badge.text }}</status-badge>
      <n-button :loading="store.update.state === 'checking'" :disabled="button.disabled" @click="onButton">{{ t(button.text) }}</n-button>
    </span>
  </setting-line>
</template>

<style scoped>
.acts {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}
</style>
