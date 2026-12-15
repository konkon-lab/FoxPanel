<!-- 组件详情里的「音色」一节(插槽 component-details)：只在本组件的详情里显示。一个音色一行：选用、试听，自己设计的还能改名、删除。
     下面是设计新音色：写描述、生成几个候选、试听、命名并保存。主进程部分尚未提供状态时不显示 -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { NButton, NInput } from 'naive-ui';
import { Pencil, Play, Square, Trash2 } from '@lucide/vue';
import { locale, textOf } from '@konkon-lab/foxpanel-window';
import AskDialog from '../../_shared/window/AskDialog.vue';
import DetailSection from '../../_shared/window/DetailSection.vue';
import { gb } from '../../_shared/window/model-files.ts';
import Notice from '../../_shared/window/Notice.vue';
import { DESIGN, KEEP, PLAY, VOICE } from './channels.ts';
import { t } from './i18n.ts';
import { DESCRIPTION_CHARS, samePlaying, TAKES, type Playing, type Voice } from './state.ts';
import { local, SELF, send } from './view.ts';

const props = defineProps<{ id: string }>();

const state = computed(() => (props.id === SELF ? local.value : null));
const nameOf = (v: Voice): string => textOf(v.name, locale.value);

// 试听：再次点击正在播放的项目即停止
const playing = (what: Playing): boolean => samePlaying(state.value?.playing ?? null, what);
const toggle = (what: Playing): void => send(PLAY, playing(what) ? null : what);

const description = ref('');
const canDesign = computed(() => state.value?.packs.some(p => p.pack === 'design' && p.ready) === true);
const generateText = computed(() => {
  const s = state.value;
  if (!s?.designing) return t(s?.takes ? 'tl.again' : 'tl.generate');
  return s.loading ? t('tl.loading') : t('tl.generating', { n: Math.min(s.takes + 1, TAKES), total: TAKES });
});
const designFault = computed(() => {
  const f = state.value?.designFault ?? null;
  if (!f) return '';
  return f.kind === 'other' ? t('tl.designFault', { text: f.text }) : t('tl.lowMemory', { free: gb(f.free, 1), need: gb(f.need, 1) });
});

// 保存候选的对话框：待保存的候选及建议名称
const keeping = ref(false);
const take = ref(0);
const suggested = computed(() => t('tl.saveName', { n: (state.value?.voices.filter(v => !v.preset).length ?? 0) + 1 }));
function askKeep(index: number): void {
  take.value = index;
  keeping.value = true;
}
// 重命名、删除的对话框：目标音色
const target = ref<Voice | null>(null);
const targetName = computed(() => (target.value ? nameOf(target.value) : ''));
const renaming = ref(false);
const removing = ref(false);
function ask(dialog: 'rename' | 'remove', v: Voice): void {
  target.value = v;
  (dialog === 'rename' ? renaming : removing).value = true;
}
</script>

<template>
  <detail-section v-if="state" :title="t('tl.voices')" legend="VOICES">
    <div v-for="v in state.voices" :key="v.id" class="voice" :class="{ on: v.id === state.voice }">
      <label>
        <input type="radio" name="tts-local-voice" :checked="v.id === state.voice" @change="send(VOICE, { action: 'use', id: v.id })">
        <span><b>{{ nameOf(v) }}</b><span class="desc" :title="textOf(v.description, locale)">{{ textOf(v.description, locale) }}</span></span>
      </label>
      <template v-if="!v.preset">
        <button type="button" class="icon" :title="t('tl.rename')" :aria-label="t('tl.rename')" @click="ask('rename', v)"><pencil :size="18" /></button>
        <button type="button" class="icon" :title="t('tl.remove')" :aria-label="t('tl.remove')" @click="ask('remove', v)"><trash2 :size="18" /></button>
      </template>
      <button
        type="button" class="icon" :class="{ hot: playing({ voice: v.id }) }" :title="t(playing({ voice: v.id }) ? 'tl.stop' : 'tl.play')"
        :aria-label="t(playing({ voice: v.id }) ? 'tl.stop' : 'tl.play')" @click="toggle({ voice: v.id })"
      >
        <square v-if="playing({ voice: v.id })" :size="16" fill="currentColor" /><play v-else :size="18" />
      </button>
    </div>

    <template #body>
      <div class="design">
        <div>
          <h3>{{ t('tl.newVoice') }}</h3>
          <p class="desc">{{ t('tl.newVoiceDesc', { n: TAKES }) }}</p>
        </div>
        <n-input
          v-model:value="description" type="textarea" :placeholder="t('tl.example')" :maxlength="DESCRIPTION_CHARS" :autosize="{ minRows: 2, maxRows: 6 }"
          :aria-label="t('tl.newVoice')"
        />
        <div class="foot">
          <span v-if="canDesign" class="desc">{{ description.length }} / {{ DESCRIPTION_CHARS }}</span>
          <span v-else class="desc need">{{ t('tl.needDesign') }}</span>
          <n-button type="primary" :loading="state.designing" :disabled="!canDesign || state.designing || !description.trim()" @click="send(DESIGN, { description })">{{ generateText }}</n-button>
        </div>
        <notice v-if="designFault" tone="error">{{ designFault }}</notice>
        <div v-if="state.takes" class="takes" :style="{ gridTemplateColumns: `repeat(${TAKES}, minmax(0, 1fr))` }">
          <div v-for="n in state.takes" :key="n" class="take">
            <b>{{ t('tl.take', { n }) }}</b>
            <button
              type="button" class="icon" :class="{ hot: playing({ take: n - 1 }) }" :title="t(playing({ take: n - 1 }) ? 'tl.stop' : 'tl.play')"
              :aria-label="t(playing({ take: n - 1 }) ? 'tl.stop' : 'tl.play')" @click="toggle({ take: n - 1 })"
            >
              <square v-if="playing({ take: n - 1 })" :size="16" fill="currentColor" /><play v-else :size="18" />
            </button>
            <n-button :disabled="state.designing" @click="askKeep(n - 1)">{{ t('tl.save') }}</n-button>
          </div>
        </div>
      </div>
      <ask-dialog v-model:show="keeping" :title="t('tl.saveTitle')" :body="t('tl.saveBody')" :input="suggested" :ok="t('tl.save')" @ok="name => send(KEEP, { take, name })" />
      <ask-dialog v-model:show="renaming" :title="t('tl.rename')" :input="targetName" :ok="t('tl.rename')" @ok="name => send(VOICE, { action: 'rename', id: target?.id, name })" />
      <ask-dialog
        v-model:show="removing" :title="t('tl.removeTitle', { name: targetName })" :body="t('tl.removeBody')" :ok="t('tl.remove')" danger
        @ok="send(VOICE, { action: 'remove', id: target?.id })"
      />
    </template>
  </detail-section>
</template>

<style scoped>
.voice {
  display: flex;
  align-items: center;
  min-height: 56px;
  padding-right: 8px;
  border-top: 1px solid var(--line);
}
.voice:last-child {
  border-bottom: 1px solid var(--line);
}
.voice.on {
  background: var(--accent-soft);
}
label {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 0 6px 16px;
  cursor: pointer;
}
label > span {
  min-width: 0;
}
input[type='radio'] {
  width: 18px;
  height: 18px;
  flex: none;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}
b,
h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}
.desc {
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}
label .desc {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.icon {
  width: 36px;
  height: 36px;
  flex: none;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.icon:hover {
  background: var(--hover-bg);
  color: var(--accent);
}
.icon.hot {
  color: var(--accent);
}
.design {
  margin-top: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.need {
  color: var(--warning);
}
.takes {
  display: grid;
  gap: 12px;
}
.take {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 8px 8px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--surface);
}
.take b {
  flex: 1;
}
</style>
