<!-- 设置页「虚拟麦克风」一节(仅列出编号 0 的一支)：第一行为该麦克风的情况(标签、说明)和「安装」，提供「安装」时行下为安装说明，
     已取消或安装失败时行下显示提示；驱动在运行且录音端点在用时第二行为录音音量和恢复按钮；最下方为驱动的来源及其网站，
     不随该麦克风的情况隐藏，尚未读到情况或无驱动可用时不显示。
     显示内容见 mic-view.ts -->
<script setup lang="ts">
import { computed, useId } from 'vue';
import { NButton, useThemeVars } from 'naive-ui';
import { t } from './i18n.ts';
import { micCredit, micLines } from './mic-view.ts';
import { install, micView, openSite, resetGain } from './virtual-mic.ts';

const descId = useId();
const noteId = useId();
const theme = useThemeVars();
const lines = computed(() => (micView.value ? micLines(micView.value) : null));
const credit = computed(() => (micView.value ? micCredit(micView.value) : null));
// 出错的颜色随主题而定(日间、夜间各一种)
const look = computed(() => ({ '--bad': theme.value.errorColor }));

// 安装
function onInstall(): void {
  const button = lines.value?.button;
  if (button && !button.disabled) install();
}

// 恢复为 0 dB、取消静音
function onGain(): void {
  if (lines.value) resetGain(lines.value.index);
}
</script>

<template>
  <div class="vm" :style="look">
    <template v-if="lines">
      <div class="row">
        <div class="text" aria-live="polite">
          <p class="name">
            <span>{{ lines.name }}</span>
            <span v-for="tag in lines.tags" :key="tag.key" class="tag" :class="tag.tone"><span v-if="tag.spin" class="spin" aria-hidden="true" />{{ t(tag.key) }}</span>
          </p>
          <p :id="descId" class="desc">{{ t(lines.desc.key, lines.desc.params) }}</p>
        </div>
        <span v-if="lines.button" class="act">
          <n-button
            :type="lines.button.primary ? 'primary' : 'default'" :disabled="lines.button.disabled"
            :aria-describedby="lines.note ? `${descId} ${noteId}` : descId" @click="onInstall"
          >{{ t(lines.button.key) }}</n-button>
        </span>
      </div>
      <p v-if="lines.note" :id="noteId" class="note">{{ t(lines.note) }}</p>
      <div class="notes" aria-live="polite">
        <p v-if="lines.notice" class="notice" :class="lines.notice.tone">{{ t(lines.notice.key, lines.notice.params) }}</p>
      </div>
      <div v-if="lines.volume" class="row volume">
        <div class="text">
          <p class="name">{{ t('vm.volume') }}</p>
          <p class="desc" :class="{ warn: lines.volume.warn }">{{ t(lines.volume.desc) }}</p>
        </div>
        <span class="act">
          <span class="value" :class="{ warn: lines.volume.warn }">{{ lines.volume.value ?? t('vm.muted') }}</span>
          <n-button v-if="lines.volume.fix" @click="onGain">{{ t(lines.volume.fix) }}</n-button>
        </span>
      </div>
    </template>
    <p v-if="credit" class="credit">
      <span>{{ t(credit.text.key, credit.text.params) }}</span>
      <a class="site" :href="credit.href" @click.prevent="openSite(credit.href)">{{ t(credit.link.key, credit.link.params) }}</a>
    </p>
  </div>
</template>

<style scoped>
/* 整节底部的一条细线；为所在卡片的最后一块时设置页不绘制 */
.vm {
  border-bottom: 1px solid var(--line);
}
/* 一行：左侧为名称和说明，右侧为数值和按钮 */
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 16px;
  min-height: 64px;
  padding: 12px 20px;
}
.volume {
  border-top: 1px solid var(--line);
}
.text {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin: 0;
  font-weight: 600;
}
.desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.act {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}
/* 标签：文字为色调 --tone，底色为其淡色 */
.tag {
  --tone: var(--text-secondary);
  height: 22px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--tone) 12%, transparent);
  color: var(--tone);
  font-size: 12px;
  font-weight: 400;
  white-space: nowrap;
}
.tag.ok {
  --tone: var(--success);
}
/* 录音中：底色为强调色的淡色，文字混入两成正文色(日间、夜间对比度均不低于 4.5:1) */
.tag.live {
  --tone: var(--accent);
  color: color-mix(in srgb, var(--accent) 80%, var(--text));
}
.tag.idle {
  background: var(--track);
}
.tag.warn {
  --tone: var(--warning);
  background: var(--warning-bg);
}
.tag.bad {
  --tone: var(--bad);
}
/* 正在安装时的旋转指示 */
.spin {
  width: 10px;
  height: 10px;
  flex: none;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  opacity: 0.75;
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
/* 安装说明：紧接第一行下方 */
.note {
  margin: -4px 20px 14px;
  font-size: 12px;
  color: var(--text-secondary);
}
/* 行下的提示：左侧一条色带，黄 = 注意，红 = 出错 */
.notes:empty {
  display: none;
}
.notice {
  --bar: var(--warning);
  display: flex;
  align-items: center;
  min-height: 36px;
  margin: 0 20px 14px;
  padding: 6px 12px 6px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  font-size: 12px;
  box-shadow: inset 3px 0 0 var(--bar);
  overflow-wrap: anywhere;
}
.notice.bad {
  --bar: var(--bad);
}
.value {
  font: 400 13px Consolas, "Microsoft YaHei UI", monospace;
  color: var(--text);
  white-space: nowrap;
}
.desc.warn,
.value.warn {
  color: var(--warning);
}
.value.warn {
  font-weight: 600;
}
/* 驱动的来源：整节最下方的一行 */
.credit {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  margin: 0;
  padding: 10px 20px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  color: var(--text-secondary);
}
.site {
  color: var(--accent);
  text-decoration: none;
}
.site:hover,
.site:focus-visible {
  text-decoration: underline;
}
/* 宽度较窄时右侧的按钮、数值排到说明下方 */
@media (max-width: 700px) {
  .row {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 10px;
  }
  .act {
    justify-self: start;
  }
}
</style>
