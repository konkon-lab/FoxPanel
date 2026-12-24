<!-- 新版本弹窗：检查到新版本时盖在整个窗口上，占窗口宽和高的各 80%(有上限)，上中下三段。
     上：新版本号，下一行是当前版本和发布日期，右边是用浏览器打开发布页的链接(没有发布页时不显示)。
     中：这一版的更新日志(小标题、列表项、段落，只有文字)，多了在框里滚。
     下：左边是下载进度或「已下载」，右边「跳过此版本」「稍后」和主按钮(下载更新 / 重启并安装)。
     点击「稍后」、遮罩或按 Esc 关闭后，本次运行中不再为同一版本弹出；点击「跳过此版本」后不再为该版本弹出。
     是否显示、左下角文字和主按钮由 update-view.ts 决定；没有新版本时框内为空，外框保留到关闭动画结束 -->
<script setup lang="ts">
import { computed } from 'vue';
import { NButton, NModal } from 'naive-ui';
import { fox, store } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import { dismissed, skipped } from './skipped.ts';
import { progressOf, promptButtonOf, promptOf, releaseOf } from './update-view.ts';

const release = computed(() => releaseOf(store.update));
const show = computed(() => promptOf(release.value, dismissed.value, skipped.value));
// 标题下方一行：当前版本，有发布日期时附于其后
const about = computed(() => {
  const current = t('upd.current', { v: store.version });
  const date = release.value?.date;
  return date ? `${current} · ${t('upd.released', { d: date })}` : current;
});
const progress = computed(() => progressOf(store.update));
const button = computed(() => promptButtonOf(store.update.state));

function later(): void {
  if (release.value) dismissed.value = release.value.version;
}
function skipThis(): void {
  if (release.value) skipped.value = release.value.version;
}
function onButton(): void {
  void fox[button.value.action]();
}
</script>

<template>
  <n-modal :show="show" :mask-closable="true" :auto-focus="false" @update:show="(v: boolean) => !v && later()">
    <div class="dialog" role="dialog" aria-labelledby="update-title" aria-modal="true">
      <template v-if="release">
        <header>
          <div class="head">
            <h2 id="update-title">{{ t('upd.found', { v: release.version }) }}</h2>
            <p class="current">{{ about }}</p>
          </div>
          <n-button v-if="release.url" text type="primary" @click="fox.openExternal(release.url)">{{ t('upd.releasePage') }}</n-button>
        </header>
        <div class="notes" :class="{ empty: release.notes.length === 0 }" tabindex="0">
          <p v-if="release.notes.length === 0">{{ t('upd.noNotes') }}</p>
          <template v-for="(note, i) in release.notes" :key="i">
            <h3 v-if="note.kind === 'heading'">{{ note.text }}</h3>
            <p v-else-if="note.kind === 'item'" class="item">{{ note.text }}</p>
            <p v-else>{{ note.text }}</p>
          </template>
        </div>
        <footer>
          <div class="progress">
            <template v-if="progress">
              <span class="state" :class="{ ready: progress.percent === null }">{{ t(progress.key, progress.params) }}</span>
              <div
                v-if="progress.percent !== null" class="bar" role="progressbar"
                :aria-valuenow="progress.percent" aria-valuemin="0" aria-valuemax="100"
              >
                <div class="fill" :style="{ width: `${progress.percent}%` }" />
              </div>
            </template>
          </div>
          <n-button size="large" quaternary class="skip" @click="skipThis">{{ t('upd.skip') }}</n-button>
          <n-button size="large" quaternary @click="later">{{ t('upd.later') }}</n-button>
          <n-button size="large" type="primary" :disabled="button.disabled" @click="onButton">{{ t(button.text) }}</n-button>
        </footer>
      </template>
    </div>
  </n-modal>
</template>

<style scoped>
.dialog {
  width: min(80vw, 1280px);
  height: min(80vh, 860px);
  min-height: 320px;
  max-height: calc(100vh - 32px);
  box-sizing: border-box;
  padding: 32px 40px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 16px 40px rgba(17, 24, 39, 0.2);
}
header {
  display: flex;
  align-items: flex-start;
  gap: 16px;
}
.head {
  flex: 1 1 0;
  min-width: 0;
}
header .n-button {
  line-height: 34px;
}
.skip {
  color: var(--text-secondary);
}
h2 {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
}
.current {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--text-secondary);
}
.notes {
  flex: 1 1 0;
  min-height: 0;
  box-sizing: border-box;
  padding: 22px 26px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--track);
  font-size: 15px;
  line-height: 1.6;
}
.notes.empty {
  color: var(--text-secondary);
}
.notes h3 {
  margin: 6px 0 0;
  font-size: 15px;
  font-weight: 600;
}
.notes h3:first-child {
  margin-top: 0;
}
.notes p {
  margin: 0;
  overflow-wrap: anywhere;
}
.notes .item {
  position: relative;
  padding-left: 16px;
}
.notes .item::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 0.72em;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
}
footer {
  display: flex;
  align-items: center;
  gap: 10px;
}
.progress {
  flex: 1 1 0;
  min-width: 0;
  margin-right: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.state {
  font-size: 13px;
  color: var(--text-secondary);
}
.state.ready {
  color: var(--success);
}
.bar {
  height: 6px;
  border-radius: 3px;
  background: var(--track);
  overflow: hidden;
}
.fill {
  height: 6px;
  background: var(--accent);
  transition: width 0.2s ease;
}
@media (prefers-reduced-motion: reduce) {
  .fill {
    transition: none;
  }
}
</style>
