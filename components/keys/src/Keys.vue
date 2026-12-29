<!-- 键区渲染器：按布局 JSON 画键，宽度按 u 计(1u = 键距 − 间隙)，所有键同色；1u 按最宽一行和行数在插槽里放得下的最大值算。
     语言包提供键帽时，字母键中央显示其文字，左上角为拉丁字母，右上角为 Shift 的字；语言键按已启用的语言包数量显示：两种时显示「甲/乙」(当前的加深)，多于两种时显示当前的简称，仅有一种时禁用；按下交给属性 langKey(按键渲染服务的 langKey：换语言或开语言面板)；模式键显示各模式的字(当前的加深)，每按一次切换到下一个模式，仅有一种模式时禁用。
     text 键直接插入文字(两个都是字母时跟字母一样受 Caps 影响)；Shift 按一次作用于一个字符，450 毫秒内连按两次锁定(箭头变实心)；Caps 只影响字母；repeat 的键按住连发。
     按住空格说话可用时(设置已开启、语音输入可用、不在输入中)，空格按住满 0.4 秒开始语音输入、期间不连发，松开结束，不满即松开是一个空格；
     期间空格保持按下的样子，它的正上方浮出语音浮窗 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { KeyboardAction } from '@konkon-lab/foxpanel-sdk';
import { layoutWidth, type KeyDef, type LayoutDef } from './layout.ts';
import { useCtx } from '../../_shared/vue.ts';
import KbIcon from '../../_shared/Icon.vue';
import { keyHold } from '../../_shared/key-hold.ts';
import { KEY_NAMES } from '../../_shared/key-names.ts';
import { spaceHold } from '../../_shared/space-hold.ts';
import VoiceFloat from '../../_shared/VoiceFloat.vue';
import { ui } from './ui.ts';

const props = defineProps<{ layout: LayoutDef; langKey: (key: HTMLElement) => void }>();
const ctx = useCtx();
const kb = ctx.kb.state;
const pack = computed(() => ctx.kb.pack);
const mode = computed(() => ctx.kb.mode);
const act = (a: KeyboardAction): void => ctx.kb.act(a);

const UNIT_MIN_PX = 16;        // 1u 的下限(像素)
const DOUBLE_SHIFT_MS = 450;   // 两次 Shift 间隔短于此值视为连按(锁定)
const PAIR_SMALL_OVER = 4;     // 语言键上两个简称总长度超过此字符数时使用小字号

// 键距 1u：按最宽一行和行数，取插槽里放得下的最大值；内边距和间隙读键区的样式(行间和键间是同一个 --gap)
const box = ref<HTMLElement | null>(null);
const unit = ref(UNIT_MIN_PX);
function fit(host: HTMLElement, keys: HTMLElement): void {
  const cs = getComputedStyle(keys);
  const gap = parseFloat(cs.rowGap) || 0;
  const w = host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + gap;
  const h = host.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) + gap;
  unit.value = Math.max(UNIT_MIN_PX, Math.min(w / layoutWidth(props.layout), h / props.layout.rows.length));
}
let ro: ResizeObserver | undefined;
onMounted(() => {
  const keys = box.value;
  const host = keys?.parentElement;
  if (!keys || !host) return;
  fit(host, keys);
  ro = new ResizeObserver(() => fit(host, keys));
  ro.observe(host);
});
onBeforeUnmount(() => ro?.disconnect());

const shifted = computed(() => ui.shift || ui.shiftLock);
// 语言包键帽：字母 → [中间, 右上角]，Shift 按下时两个字对调
const keycaps = computed(() => {
  const out = new Map<string, [string, string]>();
  for (const [letter, [normal, shift]] of Object.entries(pack.value.keycaps ?? {})) {
    out.set(letter, !shift ? [normal, ''] : shifted.value ? [shift, normal] : [normal, shift]);
  }
  return out;
});
const cap = (k: KeyDef): [string, string] | undefined => (k.letter ? keycaps.value.get(k.letter) : undefined);
// 模式键上各模式的字
const modeKeys = computed(() => pack.value.modes.map(m => ({ id: m.id, key: ctx.i18n.text(m.key), cur: m.id === mode.value.id })));

const langPair = computed(() => kb.packs.length === 2);
const langKeys = computed(() => kb.packs.map(p => ({ id: p.id, short: p.short, lang: p.lang, cur: p.id === pack.value.id })));
const langSmall = computed(() => langKeys.value.reduce((n, l) => n + l.short.length, 0) > PAIR_SMALL_OVER);

function nextMode(): void {
  const { modes } = pack.value;
  const next = modes[(modes.findIndex(m => m.id === mode.value.id) + 1) % modes.length]!;
  act({ kind: 'lang', lang: pack.value.id, mode: next.id });
}
const width = (k: KeyDef): string => `calc(${k.units} * var(--unit) - var(--gap))`;
const upper = (k: KeyDef): boolean => shifted.value !== ui.caps && !!k.letter;

// text 键：两个都是字母(大小写一对)时与字母键同样受 Caps 影响，否则仅取决于 Shift
const letterLike = (t: [string, string]): boolean => t[0] !== t[1] && t[0].toUpperCase() === t[1];
const textOf = (t: [string, string]): string => ((letterLike(t) ? shifted.value !== ui.caps : shifted.value) ? t[1] : t[0]);

// 模式键、语言键无可切换项时禁用
const disabled = (k: KeyDef): boolean => (k.fn === 'mode' && modeKeys.value.length < 2) || (k.fn === 'lang' && kb.packs.length < 2);

// 读屏名字：空格、退格、语言键、模式键
function ariaLabel(k: KeyDef): string | undefined {
  if (k.code === 'Space') return ctx.i18n.text(KEY_NAMES.space);
  if (k.code === 'Backspace') return ctx.i18n.text(KEY_NAMES.backspace);
  if (k.fn === 'lang') return ctx.i18n.text(KEY_NAMES.lang);
  if (k.fn === 'mode') return ctx.i18n.text(KEY_NAMES.mode);
  return undefined;
}

let lastShift = 0;
function shiftTap(): void {
  const now = performance.now();
  if (ui.shiftLock) {
    ui.shiftLock = false;
    ui.shift = false;
  } else if (ui.shift && now - lastShift < DOUBLE_SHIFT_MS) {
    ui.shiftLock = true;
  } else {
    ui.shift = !ui.shift;
  }
  lastShift = now;
}

// repeat = 按住连发的
function press(k: KeyDef, repeat = false): void {
  switch (k.fn) {
    case 'shift': return shiftTap();
    case 'caps': ui.caps = !ui.caps; return;
    case 'pgup': return ctx.kb.page(-1);
    case 'pgdn': return ctx.kb.page(1);
    case 'mode': return nextMode();
  }
  if (k.text) act({ kind: 'text', text: textOf(k.text) });
  else if (k.code) act({ kind: 'key', code: k.code, shift: k.letter ? upper(k) : shifted.value, ...(repeat ? { repeat } : {}) });
  else return;
  if (ui.shift && !ui.shiftLock && (k.letter || k.dual || k.text)) ui.shift = false;
}

// 按住连发
const { press: hold, release } = keyHold();
// 按住空格说话：按住说话可用时空格不连发，松开(不论指针是否仍在空格上)时才输入空格或结束语音输入
const speaking = ref(false);
const space = computed(() => props.layout.rows.flat().find(k => k.code === 'Space'));
const voiceHold = spaceHold(ctx.kb, () => { if (space.value) press(space.value); }, on => { speaking.value = on; });
// key = 按下的那个键的元素
function down(k: KeyDef, key: EventTarget | null): void {
  release();
  if (k.fn === 'lang') {
    if (key instanceof HTMLElement) props.langKey(key);
  } else if (k.code === 'Space' && voiceHold.down()) {
    return;
  } else if (k.repeat) {
    hold(repeat => press(k, repeat));
  } else {
    press(k);
  }
}
function up(): void {
  release();
  voiceHold.up();
}
document.addEventListener('mouseup', up);
onBeforeUnmount(() => {
  release();
  voiceHold.cancel();
  document.removeEventListener('mouseup', up);
});
</script>

<template>
  <div ref="box" class="keys card" :style="{ '--unit': `${unit}px` }" @mouseleave="release">
    <div v-for="(row, r) in props.layout.rows" :key="r" class="row">
      <template v-for="k in row" :key="k.id">
      <span v-if="k.spacer" class="spacer" :style="{ width: width(k) }" />
      <button
        v-else type="button" class="key" :style="{ width: width(k) }" :disabled="disabled(k)"
        :class="{
          on: (k.fn === 'shift' && shifted) || (k.fn === 'caps' && ui.caps), lock: k.fn === 'shift' && ui.shiftLock,
          'caps-on': k.fn === 'caps' && ui.caps, 'lang-open': k.fn === 'lang' && ui.langAnchor !== null,
          held: k.code === 'Space' && speaking,
        }"
        :aria-label="ariaLabel(k)"
        :aria-pressed="k.fn === 'shift' ? shifted : k.fn === 'caps' ? ui.caps : undefined"
        :aria-expanded="k.fn === 'lang' && kb.packs.length > 2 ? ui.langAnchor !== null : undefined"
        :data-fn="k.fn" @mousedown="down(k, $event.currentTarget)"
      >
        <template v-if="cap(k)">
          <span class="latin">{{ k.letter }}</span><span v-if="cap(k)?.[1]" class="alt">{{ cap(k)?.[1] }}</span>
          <span class="cap" :lang="pack.lang">{{ cap(k)?.[0] }}</span>
        </template>
        <span v-else-if="k.text && letterLike(k.text)" class="letter">{{ textOf(k.text) }}</span>
        <span v-else-if="k.text" class="dual" :class="{ flip: shifted }">
          <span class="top">{{ k.text[1] }}</span><span class="bottom">{{ k.text[0] }}</span>
        </span>
        <span v-else-if="k.letter" class="letter">{{ upper(k) ? k.letter.toUpperCase() : k.letter }}</span>
        <span v-else-if="k.dual" class="dual" :class="{ flip: shifted }">
          <span class="top">{{ k.dual[1] }}</span><span class="bottom">{{ k.dual[0] }}</span>
        </span>
        <kb-icon v-else-if="k.icon" :name="k.icon === 'shift' && ui.shiftLock ? 'shiftLock' : k.icon" :size="24" />
        <span v-else-if="k.fn === 'mode'" class="pair" :class="{ small: modeKeys.length > 2 }" :lang="pack.lang">
          <template v-for="(m, i) in modeKeys" :key="m.id"><template v-if="i">/</template><b :class="{ cur: m.cur && modeKeys.length > 1 }">{{ m.key }}</b></template>
        </span>
        <span v-else-if="k.fn === 'lang' && langPair" class="pair" :class="{ small: langSmall }">
          <template v-for="(l, i) in langKeys" :key="l.id"><template v-if="i">/</template><b :class="{ cur: l.cur }" :lang="l.lang">{{ l.short }}</b></template>
        </span>
        <span v-else-if="k.fn === 'lang'" class="lang" :lang="pack.lang">{{ pack.short }}<small v-if="kb.packs.length > 2">▴</small></span>
        <span v-else class="label" :class="{ arrow: k.label && k.label.length === 1 }">{{ k.label }}</span>
        <voice-float v-if="k.code === 'Space'" />
      </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.keys {
  flex: 0 0 auto;
  margin: auto;
  display: flex;
  flex-direction: column;
  gap: var(--gap);
  padding: 10px;
}
.spacer {
  flex: 0 0 auto;
}
.row {
  height: calc(var(--unit) - var(--gap));
  display: flex;
  gap: var(--gap);
}
.key {
  position: relative;
  flex: 0 0 auto;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 500;
}
.letter {
  font-size: 21px;
}
.dual {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  line-height: 1;
}
.dual .top {
  font-size: 13px;
  color: var(--sub);
}
.dual .bottom {
  font-size: 20px;
}
/* Shift 按下：上面的字符变成主字 */
.dual.flip .top {
  font-size: 20px;
  color: var(--text);
}
.dual.flip .bottom {
  font-size: 13px;
  color: var(--sub);
}
.label {
  font-size: 14px;
}
.label.arrow {
  font-size: 18px;
}
.cap {
  font-size: 22px;
}
.latin,
.alt {
  position: absolute;
  top: 4px;
  line-height: 1;
  color: var(--sub);
}
.latin {
  left: 6px;
  font-size: 11px;
}
.alt {
  right: 6px;
  font-size: 12px;
}
.pair {
  font-size: 15px;
  color: var(--sub);
}
.pair.small {
  font-size: 13px;
}
.pair b {
  font-weight: 500;
}
.pair b.cur {
  color: var(--text);
  font-weight: 600;
}
.lang {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 18px;
  font-weight: 700;
}
.lang small {
  font-size: 11px;
}
.key:disabled {
  opacity: 0.45;
}
.key.on,
.key.lang-open {
  color: var(--accent);
}
/* 按住空格说话期间：空格保持按下的样子 */
.key.held {
  color: var(--accent);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 2px var(--accent);
}
/* Shift 锁定 / Caps 启用时：键底同样使用浅主色 */
.key.lock,
.key.caps-on,
.key.lang-open {
  background: var(--accent-soft);
  box-shadow: 0 1px 0 var(--edge);
}
</style>
