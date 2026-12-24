<!-- 本组件详情里的「基础设置」一节：开发者模式；设置组件启用时这一项在设置页，此节不显示 -->
<script setup lang="ts">
import HostSettings from '../../_shared/window/HostSettings.vue';
import { devModeRow } from './dev-mode.ts';
import { settingsService } from './settings.ts';

const SELF = 'yanuo.window-components';   // 本组件

defineProps<{ id: string }>();
</script>

<template>
  <host-settings v-if="id === SELF && settingsService === null" :owner="id" :rows="[devModeRow]" />
</template>
