<!-- 经典外壳(1400×490)：候选栏、输入框，下面是键区 + 右侧面板(当前侧栏页 + 竖排侧栏：上面页签，下面侧栏按钮)。
     插槽为带 data-slot 的元素，由宿主挂载部件；下半部分标记 data-region="body"，展开的候选覆盖其上。
     候选栏、输入框、键区的插槽里没有部件时放一条缺件提示。
     键区插槽可包含多个布局：显示面板指定的布局(ctx.panel.selected，未指定时为第一个)，其余隐藏。
     当前布局声明期望宽度时，键区插槽采用该宽度，面板总宽度随之调整(候选栏、输入框、右侧面板尺寸不变) -->
<script setup lang="ts">
import { computed, reactive, ref, watchEffect } from 'vue';
import { errorText } from '../../_shared/util.ts';
import { useCtx, useWords } from '../../_shared/vue.ts';
import { FRAME_STYLE, panelWidth } from './frame.ts';
import { activePage, readIcon } from './tabs.ts';
import { TEXT, type RequiredSlot } from './words.ts';

const ctx = useCtx();
const t = useWords(TEXT);
const missing = (slot: RequiredSlot): boolean => ctx.panel.parts(slot).length === 0;

// 键区：显示面板指定的布局，其余隐藏
const layouts = computed(() => ctx.panel.parts('layout'));
const layout = computed(() => {
  const id = activePage(layouts.value.map(p => p.id), ctx.panel.selected('layout') ?? '');
  return layouts.value.find(p => p.id === id);
});
watchEffect(() => {
  for (const p of layouts.value) p.el.hidden = p !== layout.value;
});
// 布局声明的期望宽度(像素)；未声明时键区占满剩余宽度，面板采用清单中的宽度
const layoutWidth = computed(() => layout.value?.preferred?.width);
watchEffect(() => ctx.panel.resize(layoutWidth.value === undefined ? undefined : panelWidth(layoutWidth.value)));

// 侧栏页：显示页签选中的页面，其余页面隐藏
const pages = computed(() => ctx.panel.parts('sidepage'));
const picked = ref('');
const active = computed(() => activePage(pages.value.map(p => p.id), picked.value));
watchEffect(() => {
  for (const p of pages.value) p.el.hidden = p.id !== active.value;
});

// 页签图标：读取 svg 文本并内联，使图标随文字颜色变化。读取失败时保留空的一项，页签显示名称首字，不重复读取
const icons = reactive<Record<string, string>>({});
watchEffect(() => {
  for (const p of pages.value) {
    const { id, icon } = p;
    if (!icon || id in icons) continue;
    icons[id] = '';
    readIcon(icon).then(svg => { icons[id] = svg; }).catch((e: unknown) => ctx.log(`cannot read the tab icon of ${id}: ${errorText(e)}`, 'warn'));
  }
});
</script>

<template>
  <div class="shell" :style="FRAME_STYLE">
    <div data-slot="candidates" class="candidates">
      <div v-if="missing('candidates')" class="fox-notice">{{ t.candidates }}</div>
    </div>
    <div data-slot="textfield" class="textfield">
      <div v-if="missing('textfield')" class="fox-notice">{{ t.textfield }}</div>
    </div>
    <div class="bottom" data-region="body">
      <div data-slot="layout" class="layout" :style="layoutWidth === undefined ? undefined : { flex: '0 0 auto', width: `${layoutWidth}px` }">
        <div v-if="missing('layout')" class="fox-notice">{{ t.layout }}</div>
      </div>
      <div class="side">
        <div data-slot="sidepage" class="page" />
        <div class="rail">
          <div v-if="pages.length > 1" class="tabs">
            <button
              v-for="p in pages" :key="p.id" type="button" class="tab" :class="{ on: p.id === active }" :aria-pressed="p.id === active" :aria-label="p.name"
              @mousedown="picked = p.id"
            >
              <!-- eslint-disable-next-line vue/no-v-html -->
              <span v-if="icons[p.id]" class="icon" v-html="icons[p.id]" />
              <span v-else class="initial">{{ p.name.slice(0, 1) }}</span>
            </button>
          </div>
          <span class="grow" />
          <div data-slot="sidebutton" class="buttons" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shell {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: var(--shell-pad);
  display: flex;
  flex-direction: column;
  gap: var(--shell-gap);
  border-radius: 6px;
  background: var(--panel);
}
.candidates {
  height: 52px;
  flex: 0 0 auto;
  display: flex;
}
.textfield {
  height: 56px;
  flex: 0 0 auto;
  display: flex;
}
.bottom {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  gap: var(--shell-gap);
}
.layout {
  flex: 1;
  min-width: 0;
  display: flex;
}
.side {
  width: var(--shell-side);
  flex: 0 0 auto;
  display: flex;
  gap: 8px;
}
.page {
  flex: 1;
  min-width: 0;
  display: flex;
}
.rail {
  width: 52px;
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.tabs {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 3px;
  border-radius: 6px;
  background: var(--track);
}
.tab {
  width: 46px;
  height: 46px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  color: var(--sub);
}
.tab.on {
  background: var(--track-on);
  box-shadow: 0 0 0 1px var(--line), 0 1px 2px rgba(17, 24, 39, 0.06);
  color: var(--text);
}
.icon {
  display: flex;
}
.icon :deep(svg) {
  width: 22px;
  height: 22px;
}
.initial {
  font-size: 15px;
  font-weight: 600;
}
.grow {
  flex: 1;
}
.buttons {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
/* 侧栏按钮的部件元素(由宿主创建)按内容大小 */
.buttons > :deep(.fox-part) {
  width: auto;
  height: auto;
}
</style>
