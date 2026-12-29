<!-- 候选栏：一行放得下的候选，第一个高亮；没有候选时列联想词，均不高亮(空格不选它们)；右边的按钮展开 / 收起全部候选。字形跟输入语言(lang)。
     由语音输入按钮开始的一次语音输入期间(含停止后等待结果)改为显示这一次识别出的文字：已说完的为正常颜色，正在说的半句为灰色，
     放不下时保持末尾可见；等待结果且尚无文字时显示一行说明 -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useCtx, useWords } from '../../_shared/vue.ts';
import { TEXT } from './words.ts';
import KbIcon from '../../_shared/Icon.vue';
import type { CandidateBook } from './book.ts';
import { countFit, fontKey, pick, predicting, speechOf, ui } from './ui.ts';

// currentBook = 这一刻的候选目录
const props = defineProps<{ currentBook: () => CandidateBook }>();
const ctx = useCtx();
const kb = ctx.kb.state;
const t = useWords(TEXT);

// 这一次语音输入识别出的文字；不显示它时为 null
const speech = computed(() => speechOf(kb));
// 文字变长后滚到末尾
const said = ref<HTMLElement | null>(null);
watch(speech, async () => {
  await nextTick();
  if (said.value) said.value.scrollLeft = said.value.scrollWidth;
});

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
// 候选的一行在语音输入期间不渲染，出现时才开始观察它的宽度
watch(row, el => {
  resize.disconnect();
  if (el) resize.observe(el);
});
onMounted(() => {
  if (row.value) resize.observe(row.value);
  document.fonts.addEventListener('loadingdone', measure);
});
onBeforeUnmount(() => {
  resize.disconnect();
  document.fonts.removeEventListener('loadingdone', measure);
});
</script>

<template>
  <div v-if="speech" class="bar card speech" :lang="kb.mode.lang">
    <span v-if="speech.hint" class="hint">{{ t.pending }}</span>
    <div v-else ref="said" class="said" aria-live="polite"><span>{{ speech.said }}</span><span class="partial">{{ speech.partial }}</span></div>
  </div>
  <div v-else class="bar card" :lang="kb.mode.lang">
    <div ref="row" class="row">
      <button
        v-for="(c, i) in shown" :key="c.index" type="button" class="cand" :class="{ first: !book.row.turned && i === 0 && !predicting(kb), hidden: i >= book.row.fit }"
        @mousedown="pick(ctx.kb, c)"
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
.bar.speech {
  padding: 0 16px;
}
.said {
  flex: 1;
  min-width: 0;
  font-size: 22px;
  white-space: pre;
  overflow: hidden;
}
.partial {
  color: var(--sub);
}
.hint {
  font-size: 15px;
  color: var(--sub);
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
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  font-size: 20px;
  white-space: nowrap;
}
.cand:active {
  background: var(--key);
}
.cand.first {
  border-color: transparent;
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
