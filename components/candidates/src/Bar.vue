<!-- 候选栏：一行放得下的候选，第一个高亮；右边的按钮展开 / 收起全部候选。字形跟输入语言(lang) -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useCtx, useWords } from '../../_shared/vue.ts';
import { TEXT } from './words.ts';
import KbIcon from '../../_shared/Icon.vue';
import type { CandidateBook } from './book.ts';
import { countFit, fontKey, inputLang, ui } from './ui.ts';

// currentBook = 这一刻的候选目录
const props = defineProps<{ currentBook: () => CandidateBook }>();
const ctx = useCtx();
const kb = ctx.kb.state;
const t = useWords(TEXT);

const row = ref<HTMLElement | null>(null);
// 一行最多容纳的候选数，超出部分不渲染
const BAR_MAX = 40;
const book = computed(props.currentBook);
const shown = computed(() => book.value.items.slice(book.value.row.start, book.value.row.start + BAR_MAX));
const more = computed(() => book.value.row.turned || book.value.hasNext(book.value.row));

// 测量这一行可完整容纳的候选数，无法容纳的隐藏(不显示被截断的部分)；该行候选或字体(随输入语言和界面语言)变化时重新测量。
// 这一行没排满、后面还有没取的候选时续取
function measure(): void {
  if (!row.value) return;
  const fit = countFit(row.value, 'x');
  book.value.row.fit = fit;
  if (fit === shown.value.length && fit < BAR_MAX) void book.value.extend(BAR_MAX - fit);
}
watch([shown, () => fontKey(kb)], measure, { flush: 'post' });
const resize = new ResizeObserver(measure);
onMounted(() => {
  resize.observe(row.value!);
  document.fonts.addEventListener('loadingdone', measure);
});
onBeforeUnmount(() => {
  resize.disconnect();
  document.fonts.removeEventListener('loadingdone', measure);
});
</script>

<template>
  <div class="bar card" :lang="inputLang(kb)">
    <div ref="row" class="row">
      <button
        v-for="(c, i) in shown" :key="c.index" type="button" class="cand" :class="{ first: !book.row.turned && i === 0, hidden: i >= book.row.fit }"
        @mousedown="ctx.kb.act({ kind: 'select', index: c.index })"
      >{{ c.text }}</button>
    </div>
    <button
      type="button" class="icon-btn toggle" :class="{ open: ui.expanded }" :disabled="!more && !ui.expanded"
      :aria-label="ui.expanded ? t.collapse : t.expand" @mousedown="ui.expanded = !ui.expanded"
    >
      <kb-icon name="chevron" :size="24" />
    </button>
  </div>
</template>

<style scoped>
.bar {
  height: 100%;
  flex: 1;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px;
}
.row {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 40px;
  display: flex;
  gap: 6px;
  overflow: hidden;
}
.cand {
  flex: 0 0 auto;
  height: 40px;
  padding: 0 14px;
  border: 1px solid var(--line) !important;
  border-radius: 6px;
  background: var(--surface);
  font-size: 20px !important;
  white-space: nowrap;
}
.cand:active {
  background: var(--key);
}
.cand.first {
  border-color: transparent !important;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}
.cand.hidden {
  visibility: hidden;
}
.toggle:disabled {
  opacity: 0;
}
.toggle.open {
  transform: rotate(180deg);
}
</style>
