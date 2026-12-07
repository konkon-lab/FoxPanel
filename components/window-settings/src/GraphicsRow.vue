<!-- 页面渲染使用的显卡：显示设备型号，保存到应用设置，退出重开后生效。 -->
<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue';
import { NButton, NSelect } from 'naive-ui';
import { fox, store } from '@konkon-lab/foxpanel-window';
import SettingLine from './SettingLine.vue';
import { t } from './i18n.ts';

type Graphics = Awaited<ReturnType<typeof fox.graphics>>;
const labelId = useId();
const noteId = useId();
const state = ref<Graphics | null>(null);
const loading = ref(true);
const saving = ref(false);
const loadFailed = ref(false);
const saveFailed = ref(false);
const selected = computed(() => store.settings.app.gpu);
const adapters = computed(() => state.value?.adapters ?? []);
const preferred = computed(() => adapters.value.find(a => a.id === state.value?.preferred)?.id);
const value = computed(() => selected.value === 'high-performance' ? preferred.value ?? 'high-performance' : selected.value);
const missing = computed(() => selected.value.startsWith('gpu:') && !adapters.value.some(a => a.id === selected.value));
const pending = computed(() => state.value !== null && selected.value !== state.value.selected);
const fallback = computed(() => state.value !== null && state.value.selected !== state.value.applied && !pending.value);
const options = computed(() => {
  const items: { label: string; value: string; disabled?: boolean }[] = adapters.value.map(a => ({ label: a.name, value: a.id }));
  if (value.value === 'high-performance') items.unshift({ label: t('graphics.default'), value: 'high-performance', disabled: true });
  else if (selected.value === 'system') items.unshift({ label: t('graphics.system'), value: 'system', disabled: true });
  else if (missing.value) items.unshift({ label: t('graphics.missing'), value: selected.value, disabled: true });
  return items;
});

// 设备枚举失败时保留已保存的选择，可重试读取
async function load(): Promise<void> {
  if (saving.value) return;
  loading.value = true;
  loadFailed.value = false;
  try {
    state.value = await fox.graphics();
    loadFailed.value = state.value.error !== '';
  } catch {
    loadFailed.value = true;
  } finally {
    loading.value = false;
  }
}

// 只保存本次列表里的设备，主进程推回设置后更新下拉框
async function save(id: string): Promise<void> {
  if (loading.value || saving.value || id === selected.value || !adapters.value.some(a => a.id === id)) return;
  saving.value = true;
  saveFailed.value = false;
  try {
    await fox.setApp({ gpu: id });
  } catch {
    saveFailed.value = true;
  } finally {
    saving.value = false;
  }
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="graphics">
    <setting-line class="graphics-row" :label="t('graphics.device')" :label-id="labelId" :desc="t('graphics.description')">
      <n-select
        class="device" :value="value" :options="options" filterable placeholder=""
        :loading="loading || saving" :disabled="loading || saving || adapters.length === 0"
        :aria-labelledby="labelId" :input-props="{ 'aria-labelledby': labelId, 'aria-describedby': noteId }"
        @update:value="save"
      />
    </setting-line>
    <div :id="noteId" class="notes" aria-live="polite">
      <p v-if="loading">{{ t('graphics.loading') }}</p>
      <p v-else-if="loadFailed" class="warning">{{ t(adapters.length ? 'graphics.partial' : 'graphics.loadFailed') }}</p>
      <p v-else-if="!adapters.length">{{ t('graphics.empty') }}</p>
      <p v-else-if="fallback" class="warning">{{ t('graphics.fallback') }}</p>
      <p v-else-if="missing" class="warning">{{ t('graphics.missingHelp') }}</p>
      <p v-if="saveFailed" class="warning">{{ t('graphics.saveFailed') }}</p>
      <p v-else-if="pending">{{ t('graphics.restart') }}</p>
      <n-button v-if="!loading && (loadFailed || !adapters.length)" size="small" :disabled="saving" @click="load">{{ t('graphics.retry') }}</n-button>
    </div>
  </div>
</template>

<style scoped>
.device {
  flex: 0 1 320px;
  min-width: 180px;
  max-width: 100%;
}
.notes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 0 20px 12px;
  color: var(--text-secondary);
  font-size: 12px;
}
.notes:empty {
  display: none;
}
.notes p {
  margin: 0;
}
.warning {
  color: var(--warning);
}
@media (max-width: 700px) {
  .graphics-row {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .device {
    flex-basis: auto;
    min-width: 0;
    width: 100%;
  }
}
</style>
