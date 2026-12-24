<!-- 设置页的一行：左边名字和说明，右边控件；改了立即经 set 保存，保存失败时原因显示在说明的位置，控件回到保存着的值。
     控件：开关、下拉、分段按钮(role: radio)、滑块(role: slider)、步进器、文字框；drawable.ts 以外的类型显示「在组件页设置」(组件管理启用时才有) -->
<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { NButton, NInput } from 'naive-ui';
import { locale, SettingControl, textOf } from '@konkon-lab/foxpanel-window';
import type { SettingDef } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import { comps } from '../../_shared/window/components-service.ts';
import { isDrawable } from './drawable.ts';
import SettingLine from './SettingLine.vue';
import { t } from './i18n.ts';

// owner = 登记这一项的组件的 id；config = 这个组件的全部设置(下拉选项取自 list 设置时用)
const props = defineProps<{ owner: string; def: SettingDef; value: unknown; config: Record<string, unknown>; set: (value: unknown) => Promise<void> }>();

const label = computed(() => textOf(props.def.label, locale.value));
const error = ref('');   // 上一次保存失败的原因
const desc = computed(() => error.value || (props.def.description ? textOf(props.def.description, locale.value) : ''));

// 控件显示的值：正在保存的值，没有时为保存着的值。步进器、滑块和文字框自行保留改动，随它的变化更新
const saving = shallowRef<{ sent: unknown } | null>(null);
const shown = computed(() => (saving.value ? saving.value.sent : props.value));

async function save(v: unknown): Promise<void> {
  const own = { sent: v };
  error.value = '';
  saving.value = own;
  try {
    await props.set(v);
  } catch (e) {
    error.value = errorText(e);
  }
  if (saving.value === own) saving.value = null;
}

// 文字框的内容：离开或回车时保存
const text = ref('');
watch(shown, v => { text.value = String(v ?? ''); }, { immediate: true });
const saveText = (): void => {
  if (text.value !== String(shown.value ?? '')) void save(text.value);
};
</script>

<template>
  <setting-line :label="label" :desc="desc">
    <template v-if="isDrawable(def)">
      <n-input v-if="def.type === 'text'" v-model:value="text" class="text" :aria-label="label" @blur="saveText" @keydown.enter="saveText" />
      <setting-control v-else :owner="owner" :def="def" :value="shown" :config="config" :width="180" @update="save" />
    </template>
    <n-button v-else-if="comps" @click="comps.openComponent(owner)">{{ t('settings.inComponent') }}</n-button>
  </setting-line>
</template>

<style scoped>
.text {
  width: 260px;
}
</style>
