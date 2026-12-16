<!-- 组件详情中的「按键」一节(插槽 component-details)：仅在本组件的详情中显示。双手的按键对照表(与头显中的按键牌一致，
     Index 手柄的左手面键显示为 B、A)、摇杆的用法、「打开绑定界面」(连接 SteamVR 后可用)；手柄为 Vive 时开头显示黄色说明 -->
<script setup lang="ts">
import { computed } from 'vue';
import { NButton } from 'naive-ui';
import DetailRow from '../../_shared/window/DetailRow.vue';
import DetailSection from '../../_shared/window/DetailSection.vue';
import Notice from '../../_shared/window/Notice.vue';
import { keyRows } from './flow.ts';
import { host, openBindings } from './host.ts';
import { t } from './i18n.ts';

const SELF = 'yanuo.pad-input';   // 本组件

const props = defineProps<{ id: string }>();

const mine = computed(() => props.id === SELF);
const hands = computed(() => (['left', 'right'] as const).map(hand => ({
  hand,
  title: t(hand === 'left' ? 'pad.left' : 'pad.right'),
  rows: keyRows(hand, host.value.controller).map(r => ({
    name: r.label === 'trigger' ? t('pad.trigger') : r.label === 'grip' ? t('pad.grip') : r.label,
    text: r.text,
  })),
})));
const sticks = computed(() => [
  [t('pad.leftHold'), t('pad.leftHoldDo')], [t('pad.leftPress'), t('pad.leftPressDo')],
  [t('pad.rightPush'), t('pad.rightPushDo')], [t('pad.rightPress'), t('pad.rightPressDo')],
]);
</script>

<template>
  <detail-section v-if="mine" :title="t('pad.keys')" legend="KEYS">
    <template #body>
      <notice v-if="host.controller === 'vive'" tone="warn" class="vive">{{ t('pad.vive') }}</notice>
      <div class="hands">
        <table v-for="h in hands" :key="h.hand">
          <thead><tr><th colspan="2">{{ h.title }}</th></tr></thead>
          <tbody>
            <tr v-for="r in h.rows" :key="r.name"><td class="k">{{ r.name }}</td><td><b>{{ r.text }}</b></td></tr>
          </tbody>
        </table>
      </div>
      <table class="sticks">
        <thead><tr><th colspan="2">{{ t('pad.sticks') }}</th></tr></thead>
        <tbody>
          <tr v-for="[name, does] in sticks" :key="name"><td class="s">{{ name }}</td><td>{{ does }}</td></tr>
        </tbody>
      </table>
      <detail-row :title="t('pad.bindings')" :desc="t(host.connected ? 'pad.bindingsOn' : 'pad.bindingsOff')" class="bind">
        <n-button :disabled="!host.connected" @click="openBindings()">{{ t('pad.open') }}</n-button>
      </detail-row>
    </template>
  </detail-section>
</template>

<style scoped>
.vive {
  margin-bottom: 16px;
}
.hands {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 32px;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
th {
  padding: 10px 16px;
  text-align: left;
  font-weight: 400;
  color: var(--text-secondary);
}
td {
  padding: 10px 16px;
  border-top: 1px solid var(--line);
}
tbody tr:last-child td {
  border-bottom: 1px solid var(--line);
}
td.k {
  width: 96px;
  color: var(--text-secondary);
}
td.s {
  width: 200px;
}
b {
  font-weight: 600;
}
.sticks {
  margin-top: 16px;
}
.bind {
  border-top: 0;
}
</style>
