<!-- 本组件详情里的「基础设置」一节：组件来源和安装脚本 -->
<script setup lang="ts">
import HostSettings from '../../_shared/window/HostSettings.vue';
import { sourceRows } from './source-rows.ts';

const SELF = 'yanuo.window-market';   // 本组件

defineProps<{ id: string }>();
</script>

<template>
  <host-settings v-if="id === SELF" :owner="id" :rows="sourceRows" />
</template>
