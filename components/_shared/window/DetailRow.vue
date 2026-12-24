<!-- DetailSection 里的一行：左边名字和说明(文字 desc，或插槽 desc)，右边一排控件(默认插槽)，下方整行宽的内容放插槽 below(表格、进度条)；
     上边一条细线，最后一行下边也有一条。插槽 menu 占最右 32px 一列，行的左边留 3px，dirty 时该处为靛蓝竖条；
     inset 与设置行对齐：没有菜单的行也留出这两处 -->
<script setup lang="ts">
defineProps<{ title: string; desc?: string; inset?: boolean; dirty?: boolean }>();
const slots = defineSlots<{ default?: () => unknown; desc?: () => unknown; menu?: () => unknown; below?: () => unknown }>();
</script>

<template>
  <div class="cfg" :class="{ inset: inset || slots.menu, dirty }">
    <div>
      <h3>{{ title }}</h3>
      <p v-if="desc || slots.desc"><slot name="desc">{{ desc }}</slot></p>
    </div>
    <div class="control"><slot /></div>
    <slot name="menu" />
    <div v-if="slots.below" class="below"><slot name="below" /></div>
  </div>
</template>

<style scoped>
.cfg {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 16px;
  row-gap: 12px;
  min-height: 72px;
  padding: 10px 16px;
  border-top: 1px solid var(--line);
}
.cfg.inset {
  grid-template-columns: minmax(0, 1fr) auto 32px;
  border-left: 3px solid transparent;
}
.cfg.dirty {
  border-left-color: var(--accent);
}
.cfg:last-child {
  border-bottom: 1px solid var(--line);
}
h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}
p {
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}
.control {
  display: flex;
  align-items: center;
  gap: 8px;
}
.below {
  grid-column: 1 / -1;
}
</style>
