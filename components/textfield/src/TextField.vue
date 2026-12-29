<!-- 输入框：文字按字素排开，光标处嵌入拼音输入串(读法已固定的部分加粗)和语音输入中的未完成语句；单击定位光标，拖动选择，双击选词。
     右端是清空、复制、语音输入、发送四个同样式的按钮。字形随输入语言而定(lang：当前模式的文字语言)。
     由语音输入按钮开始的一次语音输入期间(含停止后等待结果)，这一行替换为语音条：收音时是波形，没有声音、即将自动结束时波形变为灰色平线、
     右边写剩余秒数、底边的细线随之缩短；等待结果时是三个圆点和「正在识别」。右端只保留语音输入按钮，输入框的文字在结束后恢复显示 -->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { KeyboardAction } from '@konkon-lab/foxpanel-sdk';
import { useCtx, useWords } from '../../_shared/vue.ts';
import { secondsLeft } from '../../_shared/wave.ts';
import { TEXT } from './words.ts';
import KbIcon from '../../_shared/Icon.vue';
import Wave from '../../_shared/Wave.vue';

const ctx = useCtx();
const kb = ctx.kb.state;
const voice = ctx.kb.voice;
const t = useWords(TEXT);
const act = (a: KeyboardAction): void => ctx.kb.act(a);

// 语音条：由语音输入按钮开始的一次语音输入，从开始到结果到齐；按住按键开始的不替换输入框
const bar = computed(() => kb.dictationRun !== null && !kb.dictationRun.hold);
const waiting = computed(() => kb.dictationRun?.waiting === true);
// 没有声音、即将自动结束时的倒计时；等待结果时没有
const ending = computed(() => (waiting.value ? null : voice.ending));

// 文字里的一个字素，start / end 是它在文字里的位置(UTF-16)
interface Piece { text: string; start: number; end: number }

const GRAPHEMES = new Intl.Segmenter();
const WORDS = new Intl.Segmenter(undefined, { granularity: 'word' });

const pieces = computed<Piece[]>(() => Array.from(GRAPHEMES.segment(kb.text), s => ({ text: s.segment, start: s.index, end: s.index + s.segment.length })));
const selected = (p: Piece): boolean => kb.selEnd > kb.selStart && p.start >= kb.selStart && p.end <= kb.selEnd;
// 光标前后的两段
const before = computed(() => pieces.value.filter(p => p.end <= kb.caret));
const after = computed(() => pieces.value.filter(p => p.start >= kb.caret));

// 输入串的 [from, to) 一段：fixed 是其中读法已固定的部分(加粗显示)，rest 是其余部分
const part = (from: number, to: number): { fixed: string; rest: string } => {
  const split = Math.min(Math.max(kb.compositionFixed, from), to);
  return { fixed: kb.composition.slice(from, split), rest: kb.composition.slice(split, to) };
};
// 输入串在光标前后的两段
const head = computed(() => part(0, kb.compositionCaret));
const tail = computed(() => part(kb.compositionCaret, kb.composition.length));

// 点在字的左半 / 右半：光标放在它前面 / 后面
function posOf(e: MouseEvent, p: Piece): number {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return e.clientX < r.left + r.width / 2 ? p.start : p.end;
}

// 拖动选择：按下处到指针处；指针位置没变不重复发
let dragFrom: number | null = null;
let dragTo: number | null = null;
function down(e: MouseEvent, p: Piece | null): void {
  const pos = p ? posOf(e, p) : kb.text.length;
  dragFrom = pos;
  dragTo = null;
  act({ kind: 'caret', position: pos });
}
function over(e: MouseEvent, p: Piece): void {
  if (dragFrom === null || (e.buttons & 1) === 0) return;
  const end = posOf(e, p);
  if (end === dragTo) return;
  dragTo = end;
  act({ kind: 'range', start: dragFrom, end });
}
function up(): void {
  dragFrom = null;
  dragTo = null;
}

// 双击：选中这个词
function word(p: Piece): void {
  for (const w of WORDS.segment(kb.text)) {
    const end = w.index + w.segment.length;
    if (p.start >= w.index && p.start < end) return act({ kind: 'range', start: w.index, end });
  }
}

// 光标保持在可见范围内
const caretEl = ref<HTMLElement | null>(null);
watch(() => [kb.caret, kb.text, kb.composition, kb.compositionCaret, kb.dictation], async () => {
  await nextTick();
  caretEl.value?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});
</script>

<template>
  <div v-if="bar" class="field voice card" :class="{ calm: waiting || ending !== null }">
    <template v-if="waiting">
      <div class="dots" aria-hidden="true"><i /><i /><i /></div>
      <span class="tip" role="status">{{ t.recognizing }}</span>
    </template>
    <template v-else>
      <wave :level="voice.level" :flat="ending !== null" :label="ending ? t.silent : t.listening" />
      <span v-if="ending" class="tip" role="status">{{ t.ending.replace('{n}', String(secondsLeft(ending.left))) }}</span>
    </template>
    <button
      type="button" class="icon-btn" :class="{ on: kb.dictating }" :aria-label="t.dictate" :aria-pressed="kb.dictating"
      :disabled="!kb.canDictate && !kb.dictating"
      @mousedown="act({ kind: 'dictate' })"
    ><kb-icon name="mic" :size="24" /></button>
    <span v-if="ending" class="count" :style="{ width: `${ending.left / ending.span * 100}%` }" />
  </div>
  <div v-else class="field card" :lang="kb.mode.lang">
    <div class="text" @mousedown.self="down($event, null)" @mouseup="up" @mouseleave="up">
      <span
        v-for="p in before" :key="p.start" class="ch" :class="{ sel: selected(p) }"
        @mousedown="down($event, p)" @mousemove="over($event, p)" @dblclick="word(p)"
      >{{ p.text }}</span>
      <template v-if="kb.composition">
        <span class="comp"><b v-if="head.fixed">{{ head.fixed }}</b>{{ head.rest }}</span>
        <span ref="caretEl" class="caret" aria-hidden="true" />
        <span class="comp"><b v-if="tail.fixed">{{ tail.fixed }}</b>{{ tail.rest }}</span>
      </template>
      <template v-else>
        <span v-if="kb.dictation" class="dict">{{ kb.dictation }}</span>
        <span ref="caretEl" class="caret" aria-hidden="true" />
      </template>
      <span
        v-for="p in after" :key="p.start" class="ch" :class="{ sel: selected(p) }"
        @mousedown="down($event, p)" @mousemove="over($event, p)" @dblclick="word(p)"
      >{{ p.text }}</span>
    </div>
    <button type="button" class="icon-btn" :aria-label="t.clear" @mousedown="act({ kind: 'clear' })"><kb-icon name="x" :size="24" /></button>
    <button type="button" class="icon-btn" :aria-label="t.copy" @mousedown="act({ kind: 'copy' })"><kb-icon name="copy" :size="24" /></button>
    <button
      type="button" class="icon-btn" :class="{ on: kb.dictating }" :aria-label="t.dictate" :aria-pressed="kb.dictating"
      :disabled="!kb.canDictate && !kb.dictating"
      @mousedown="act({ kind: 'dictate' })"
    ><kb-icon name="mic" :size="24" /></button>
    <button type="button" class="icon-btn" :aria-label="t.send" data-strong @mousedown="act({ kind: 'send' })"><kb-icon name="send" :size="24" /></button>
  </div>
</template>

<style scoped>
.field {
  height: 100%;
  flex: 1;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px 0 16px;
  overflow: hidden;
}
.text {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  font-size: 22px;
  white-space: pre;
  overflow: hidden;
}
.ch {
  flex: 0 0 auto;
}
.ch.sel {
  background: var(--accent-soft);
  color: var(--accent);
}
.comp {
  flex: 0 0 auto;
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 5px;
}
.comp b {
  font-weight: 700;
}
.dict {
  flex: 0 0 auto;
  color: var(--sub);
}
.caret {
  flex: 0 0 auto;
  width: 2px;
  height: 28px;
  margin: 0 1px;
  background: var(--accent);
  animation: blink 1.1s steps(1) infinite;
}
@keyframes blink {
  50% { opacity: 0; }
}
/* 语音条：与输入框同样大小，收音时边框为强调色，没有声音和等待结果时为灰色 */
.field.voice {
  position: relative;
  gap: 14px;
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.field.voice.calm {
  border-color: var(--switch-off);
  box-shadow: none;
}
.tip {
  flex: 0 0 auto;
  font-size: 15px;
  color: var(--sub);
  white-space: nowrap;
}
/* 距自动结束的时间：底边的细线，从满宽缩到 0 */
.count {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 3px;
  background: var(--accent);
}
.dots {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.dots i {
  width: 8px;
  height: 8px;
  border-radius: 4px;
  background: var(--accent);
}
.dots i:nth-child(2) {
  opacity: 0.6;
}
.dots i:nth-child(3) {
  opacity: 0.3;
}
.icon-btn:disabled {
  opacity: 0.35;
}
.icon-btn.on {
  color: var(--accent);
  background: var(--accent-soft);
}
</style>
