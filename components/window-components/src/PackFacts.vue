<!-- 组合包的几项信息排成一行：包名、版本、许可证(没写时不列) -->
<script setup lang="ts">
import type { PackInfo } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { packName } from './comp-tree.ts';

defineProps<{ pack: PackInfo }>();
</script>

<template>
  <dl class="facts">
    <div><dt>{{ t('cp.pack.name') }}</dt><dd>{{ packName(pack) }}</dd></div>
    <div><dt>{{ t('cp.pack.version') }}</dt><dd>{{ pack.version }}</dd></div>
    <div v-if="pack.license"><dt>{{ t('cp.pack.license') }}</dt><dd>{{ pack.license }}</dd></div>
  </dl>
</template>

<style scoped>
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin: 0;
}
.facts div {
  height: 32px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border: 1px solid var(--control-border);
  border-radius: var(--radius);
  background: var(--surface);
  font-size: 13px;
}
dt {
  color: var(--text-secondary);
}
dd {
  margin: 0;
}
</style>
