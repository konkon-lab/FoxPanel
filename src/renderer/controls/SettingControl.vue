<!-- 一个设置项的控件(经 @konkon-lab/foxpanel-window 交给组件)，按类型画：开关、分段按钮(select 的 radio)、滑块(number 的 slider)、步进器、
     下拉(select、音频设备、选用的组件)；别的类型不画。只发 update，不保存。清单写了 custom 的 select 下拉能自填。
     width 是下拉框的宽度(px)；dropOnly 时开关以外的类型都画成下拉(窄的卡片用) -->
<script setup lang="ts">
import { computed } from 'vue';
import { NSwitch } from 'naive-ui';
import { locale, t } from '../i18n/index.ts';
import { textOf } from '../../shared/manifest.ts';
import type { SettingDef } from '../../shared/public/manifest.ts';
import { optionsOf, shownValue } from './fields.ts';
import DropSelect from './DropSelect.vue';
import NumStep from './NumStep.vue';
import SegButtons from './SegButtons.vue';
import SliderControl from './SliderControl.vue';

const DROP_WIDTH = 220;   // 下拉框的默认宽度(px)

// owner = 设置项属于的组件的 id(选用组件的选项里不列它自己)；value = 要画的值；config = 这个组件的全部设置(下拉选项取自 list 设置时用)
const props = withDefaults(defineProps<{ owner: string; def: SettingDef; value: unknown; config: Record<string, unknown>; width?: number; dropOnly?: boolean }>(), {
  width: DROP_WIDTH, dropOnly: false,
});
const emit = defineEmits<{ update: [value: boolean | number | string] }>();

const label = computed(() => textOf(props.def.label, locale.value));
const options = computed(() => optionsOf(props.def, props.config, props.owner));
const shown = computed(() => shownValue(props.def, props.value, options.value));
</script>

<template>
  <n-switch v-if="def.type === 'toggle'" :value="value === true" :aria-label="label" @update:value="(v: boolean) => emit('update', v)" />
  <seg-buttons
    v-else-if="!dropOnly && def.type === 'select' && def.radio" :value="String(value ?? '')" :options="options" :label="label"
    @update="(v: string) => emit('update', v)"
  />
  <slider-control
    v-else-if="!dropOnly && def.type === 'number' && def.slider" :value="typeof value === 'number' ? value : def.default" :min="def.min ?? 0" :max="def.max ?? 1" :step="def.step" :label="label"
    @update="(v: number) => emit('update', v)"
  />
  <num-step
    v-else-if="!dropOnly && def.type === 'number'" :value="typeof value === 'number' ? value : null" :min="def.min" :max="def.max" :step="def.step" :label="label"
    @update="(v: number) => emit('update', v)"
  />
  <drop-select
    v-else-if="dropOnly || def.type === 'select' || def.type === 'audioOutput' || def.type === 'audioInput' || def.type === 'provider'" :value="shown" :options="options"
    :width="width" :label="label" :allow-custom="def.type === 'select' && def.custom === true" :custom-placeholder="t('core.customValue', { name: label })"
    @update="(v: string) => emit('update', v)"
  />
</template>
