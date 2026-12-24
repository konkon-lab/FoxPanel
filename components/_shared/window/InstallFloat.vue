<!-- 待确认的安装(名字和版本、形式的名字 · 作者 · 许可证、替换的版本、带代码的提醒、取消 / 安装)与最近一次错误提示(单击收起)；
     两者均不存在时不显示。位置和宽度由使用它的页面给出 -->
<script setup lang="ts">
import { NButton } from 'naive-ui';
import { locale, shapeOf, store, textOf } from '@konkon-lab/foxpanel-window';
import type { PendingInstall } from '@konkon-lab/foxpanel-sdk';
import { formNameIn, t } from './i18n.ts';

defineProps<{ pending: PendingInstall | null; error: string }>();
const emit = defineEmits<{ confirm: [ok: boolean]; dismiss: [] }>();
</script>

<template>
  <div v-if="pending || error" class="install">
    <div v-if="pending" class="confirm">
      <b>{{ t('comp.installTitle', { name: textOf(pending.manifest.name, locale), version: pending.manifest.version }) }}</b>
      <span class="meta">{{ [formNameIn(shapeOf(pending.manifest), store.comps.rows), pending.manifest.author, pending.manifest.license].join(' · ') }}</span>
      <span v-if="pending.replaces !== null" class="meta">{{ t('comp.replaces', { version: pending.replaces }) }}</span>
      <p v-if="pending.code" class="warn">{{ t('comp.codeWarn') }}</p>
      <span class="buttons">
        <n-button @click="emit('confirm', false)">{{ t('comp.cancel') }}</n-button>
        <n-button type="primary" @click="emit('confirm', true)">{{ t('comp.confirmInstall') }}</n-button>
      </span>
    </div>
    <p v-if="error" class="error" :title="error" @click="emit('dismiss')">{{ error }}</p>
  </div>
</template>

<style scoped>
.install {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.confirm {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 16px 20px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--surface);
  box-shadow: 0 8px 24px rgba(17, 24, 39, 0.14);
}
.warn {
  margin: 6px 0 0;
  color: var(--warning);
}
.buttons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
.error {
  margin: 0;
  padding: 10px 16px;
  border: 1px solid var(--warning-line);
  border-radius: var(--radius);
  background: var(--warning-bg);
  color: var(--warning);
  cursor: pointer;
}
</style>
