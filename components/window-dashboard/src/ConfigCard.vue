<!-- 仪表盘上的快捷设置卡(组件清单的 contributes.dashboard 声明)：标题旁是组件开关或「前往设置」(组件管理启用时才有)，下面按 keys 列出组件的设置项(下拉、设备、开关)；
     grow 时撑满所在列的剩余高度 -->
<script setup lang="ts">
import { computed } from 'vue';
import { NSwitch } from 'naive-ui';
import { fox, locale, setConfig, SettingControl, store, textOf } from '@konkon-lab/foxpanel-window';
import { comps } from '../../_shared/window/components-service.ts';

const props = defineProps<{ id: string; title: string; keys: readonly string[]; toggle?: string | undefined; link?: string | undefined; grow?: boolean }>();

const row = computed(() => store.comps.rows.find(r => r.id === props.id) ?? null);
const fields = computed(() => (row.value ? props.keys.flatMap(k => row.value?.settings.find(d => d.key === k) ?? []) : []));
const setOn = (on: boolean): void => void fox.compSet({ kind: 'on', id: props.id, on });
</script>

<template>
  <section v-if="row" class="dash-card" :class="{ grow }" :aria-label="title">
    <div class="card-head">
      <h2>{{ title }}</h2>
      <n-switch v-if="toggle" :value="row.on" :aria-label="toggle" @update:value="setOn" />
      <button v-if="link && comps" type="button" class="link" @click="comps.openComponent(id)">{{ link }}</button>
    </div>
    <div v-for="d in fields" :key="d.key" class="form-row">
      <span>{{ textOf(d.label, locale) }}</span>
      <setting-control
        :owner="id" :def="d" :value="row.config[d.key]" :config="row.config" :width="200" drop-only
        @update="(v: boolean | number | string) => setConfig(id, d.key, v)"
      />
    </div>
  </section>
</template>

<style scoped>
.grow {
  flex: 1;
}
/* 标题行：左标题，右操作 */
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 24px;
  margin-bottom: 4px;
}
/* 一个设置项：左边名称，右边控件 */
.form-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  white-space: nowrap;
}
.form-row > :deep(:last-child) {
  flex: 0 1 auto;
  min-width: 0;
}
.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.link:hover {
  text-decoration: underline;
}
</style>
