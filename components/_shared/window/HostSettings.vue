<!-- 组件详情里的「基础设置」一节，各行由组件读写(WindowSettingRow)：改动立即保存，保存失败的原因显示在说明的位置；
     最右「⋯」菜单恢复默认值 -->
<script setup lang="ts">
import { computed, reactive } from 'vue';
import { NDropdown } from 'naive-ui';
import { Ellipsis } from '@lucide/vue';
import { locale, SettingControl, textOf } from '@konkon-lab/foxpanel-window';
import type { WindowSettingRow } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../util.ts';
import { t } from './i18n.ts';
import DetailRow from './DetailRow.vue';
import DetailSection from './DetailSection.vue';
import RowButton from './RowButton.vue';

// owner = 这些设置所在详情的组件的 id
const props = defineProps<{ owner: string; rows: readonly WindowSettingRow[] }>();

const errors = reactive<Record<string, string>>({});   // 设置项的键 → 上一次保存失败的原因
const shown = computed(() => props.rows.map(row => ({
  row, key: row.def.key, value: row.get(),
  label: textOf(row.def.label, locale.value),
  desc: errors[row.def.key] ?? (row.def.description ? textOf(row.def.description, locale.value) : ''),
})));

async function save({ def, set }: WindowSettingRow, value: unknown): Promise<void> {
  delete errors[def.key];
  try {
    await set(value);
  } catch (e) {
    errors[def.key] = errorText(e);
  }
}
const reset = (row: WindowSettingRow): Promise<void> => save(row, 'default' in row.def ? row.def.default : null);
</script>

<template>
  <detail-section :title="t('cp.config')" legend="CONFIG">
    <detail-row v-for="{ row, key, value, label, desc } in shown" :key="key" :title="label" :desc="desc">
      <setting-control :owner="owner" :def="row.def" :value="value" :config="{}" :width="240" @update="(v: boolean | number | string) => save(row, v)" />
      <template #menu>
        <n-dropdown trigger="click" :options="[{ key: 'reset', label: t('cp.reset') }]" placement="bottom-end" @select="reset(row)">
          <row-button :title="t('cp.more', { name: label })"><ellipsis :size="16" /></row-button>
        </n-dropdown>
      </template>
    </detail-row>
  </detail-section>
</template>
