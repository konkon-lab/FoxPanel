<!-- 候选展开(弹层，盖住外壳主体)：一页排满候选，右边上下翻页。字形跟输入语言(lang) -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useCtx, useWords } from '../../_shared/vue.ts';
import { TEXT } from './words.ts';
import KbIcon from '../../_shared/Icon.vue';
import type { CandidateItem } from '@konkon-lab/foxpanel-sdk';
import type { CandidateBook } from './book.ts';
import { countFit, fontKey, pick, ui } from './ui.ts';

// currentBook = 这一刻的候选目录
const props = defineProps<{ currentBook: () => CandidateBook }>();
const ctx = useCtx();
const kb = ctx.kb.state;
const t = useWords(TEXT);

const grid = ref<HTMLElement | null>(null);
const book = computed(props.currentBook);
// 每次展开从第一页开始显示
book.value.page.rewind();
// 渲染的候选数：最短词排满一页的个数再加一(用于判断当前页是否已排满)
const windowSize = ref(1);
const shown = computed(() => book.value.items.slice(book.value.page.start, book.value.page.start + windowSize.value));

// 测量这一页可完整容纳的候选数(浏览器按词宽换行)，无法容纳的隐藏；该页候选或字体(随输入语言和界面语言)变化时重新测量。
// 当前页未排满时续取至排满，排满后预取下一页
function measure(): void {
  const el = grid.value;
  if (!el || !el.clientWidth || !el.clientHeight) return;
  const button = el.firstElementChild;
  if (button instanceof HTMLElement) {
    const style = getComputedStyle(el);
    const gapX = parseFloat(style.columnGap);
    const gapY = parseFloat(style.rowGap);
    const columns = Math.max(1, Math.floor((el.clientWidth + gapX) / (parseFloat(getComputedStyle(button).minWidth) + gapX)));
    const rows = Math.floor((el.clientHeight + gapY) / (button.offsetHeight + gapY));
    windowSize.value = columns * rows + 1;
  }
  const page = book.value.page;
  page.fit = countFit(el, 'y');
  const available = book.value.items.length - page.start;
  const target = available === page.fit ? windowSize.value : page.fit * 2 + 1;
  if (target > available) void book.value.extend(target - available);
}
watch([shown, () => fontKey(kb)], measure, { flush: 'post' });
const resize = new ResizeObserver(measure);
onMounted(() => {
  measure();
  resize.observe(grid.value!);
  document.fonts.addEventListener('loadingdone', measure);
});
onBeforeUnmount(() => {
  resize.disconnect();
  document.fonts.removeEventListener('loadingdone', measure);
});

function turn(dir: -1 | 1): void {
  void book.value.turn(book.value.page, dir);
}

function choose(item: CandidateItem): void {
  pick(ctx.kb, item);
  ui.expanded = false;
}
</script>

<template>
  <div class="more card" :lang="kb.mode.lang">
    <div ref="grid" class="grid">
      <button
        v-for="(c, i) in shown" :key="c.index" type="button" class="cand" :class="{ hidden: i >= book.page.fit }"
        @mousedown="choose(c)"
      >{{ c.text }}</button>
    </div>
    <div class="pager">
      <button type="button" class="page key" :disabled="!book.page.turned" :aria-label="t.prev" :title="t.prev" @mousedown="turn(-1)">
        <kb-icon name="up" :size="28" />
      </button>
      <button
        type="button" class="page key" :disabled="!book.hasNext(book.page)" :aria-label="t.next" :title="t.next"
        @mousedown="turn(1)"
      >
        <kb-icon name="chevron" :size="28" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.more {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  display: flex;
  gap: 10px;
  padding: 10px;
}
.grid {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: 8px;
  overflow: hidden;
}
.cand {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  height: 52px;
  min-width: 64px;
  padding: 0 16px;
  border: 1px solid var(--line);
  border-radius: 6px;
  font-size: 22px;
  white-space: nowrap;
}
.cand:active {
  background: var(--key);
}
.cand.hidden {
  visibility: hidden;
}
.pager {
  width: 72px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.page {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}
.page:disabled {
  opacity: 0.4;
}
</style>
