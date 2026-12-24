<!-- 组件详情里的「提示词」一节：只在本组件的详情里显示。显示所选的翻译服务、
     它是否正在运行、是否使用提示词；下方编辑提示词：保存或恢复默认。主进程部分尚未提供状态时不显示 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NButton, NInput } from 'naive-ui';
import { locale, textOf } from '@konkon-lab/foxpanel-window';
import DetailSection from '../../_shared/window/DetailSection.vue';
import Notice from '../../_shared/window/Notice.vue';
import { PROMPT } from './channels.ts';
import { t } from './i18n.ts';
import { DEFAULT_PROMPT, PROMPT_CHARS } from './prompt.ts';
import { local, SELF, send } from './view.ts';

const props = defineProps<{ id: string }>();

const state = computed(() => (props.id === SELF ? local.value : null));
// 所选翻译服务的名字；未选用时为 null
const translator = computed(() => {
  const info = state.value?.translator;
  if (!info || info.id === null) return null;
  return info.name === null ? info.id : textOf(info.name, locale.value);
});

const draft = ref('');
// 主进程部分保存的提示词更新(已保存或已恢复默认)时，将输入框内容同步为该提示词
watch(() => state.value?.prompt, saved => { draft.value = saved ?? ''; }, { immediate: true });
const changed = computed(() => draft.value.trim() !== '' && draft.value.trim() !== state.value?.prompt);
</script>

<template>
  <detail-section v-if="state" :title="t('st.prompt')" legend="PROMPT">
    <template #body>
      <notice v-if="translator === null" class="line" tone="warn">{{ t('st.noTranslator') }}</notice>
      <template v-else>
        <p class="using">{{ t('st.translator', { name: translator }) }}</p>
        <notice v-if="state.translator.prompt === null" class="line" tone="warn">{{ t('st.notRunning', { name: translator }) }}</notice>
        <notice v-else-if="!state.translator.prompt" class="line" tone="info">{{ t('st.promptUnused') }}</notice>
      </template>
      <p class="desc">{{ t('st.promptDesc') }}</p>
      <n-input v-model:value="draft" type="textarea" :rows="5" :maxlength="PROMPT_CHARS" show-count :aria-label="t('st.prompt')" />
      <div class="acts">
        <n-button :disabled="state.prompt === DEFAULT_PROMPT" @click="send(PROMPT, null)">{{ t('st.reset') }}</n-button>
        <n-button type="primary" :disabled="!changed" @click="send(PROMPT, { text: draft })">{{ t('st.save') }}</n-button>
      </div>
    </template>
  </detail-section>
</template>

<style scoped>
.using {
  margin: 0 0 8px;
  font-size: 14px;
}
.line {
  margin-bottom: 12px;
}
.desc {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--text-secondary);
}
.acts {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}
</style>
