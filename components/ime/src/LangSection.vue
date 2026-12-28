<!-- 语言组件详情里的「基础设置」一节：模式多于一个时选输入模式(立即生效)；用拼音用户词库的语言能导入搜狗词库、管理个人词库；
     不是语言组件、或这几样都没有时不显示 -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { NButton, NSelect } from 'naive-ui';
import { locale, textOf } from '@konkon-lab/foxpanel-window';
import { MODE, SOGOU } from './channels.ts';
import { importing, info, send } from './state.ts';
import { t } from './i18n.ts';
import DetailRow from '../../_shared/window/DetailRow.vue';
import DetailSection from '../../_shared/window/DetailSection.vue';
import WordsDialog from './WordsDialog.vue';

const props = defineProps<{ id: string }>();

const lang = computed(() => info.langs.find(l => l.id === props.id) ?? null);
const modes = computed(() => (lang.value?.modes ?? []).map(m => ({ value: m.id, label: textOf(m.label, locale.value) })));
const modeId = computed(() => info.modes[props.id] ?? lang.value?.modes[0]?.id ?? '');
const shown = computed(() => modes.value.length > 1 || lang.value?.pinyin === true);
const sogouDesc = computed(() => info.sogou.error ?? (info.sogou.words ? t('ime.sogouDone', { n: info.sogou.words.toLocaleString() }) : t('ime.sogouDesc')));
const wordsDesc = computed(() => (info.words.loaded ? t('ime.wordsCount', { n: info.words.total.toLocaleString() }) : t('ime.wordsDesc')));
const managing = ref(false);   // 个人词库对话框开着

function setMode(mode: string): void {
  info.modes = { ...info.modes, [props.id]: mode };
  send(MODE, { id: props.id, mode });
}
</script>

<template>
  <detail-section v-if="shown" :title="t('ime.config')" legend="CONFIG">
    <detail-row v-if="modes.length > 1" :title="t('ime.mode')" inset>
      <n-select class="sel" :value="modeId" :options="modes" :aria-label="t('ime.mode')" @update:value="setMode" />
    </detail-row>
    <detail-row v-if="lang?.pinyin" :title="t('ime.sogou')" :desc="sogouDesc" inset>
      <n-button :loading="importing" @click="send(SOGOU)">{{ t('ime.sogouImport') }}</n-button>
    </detail-row>
    <detail-row v-if="lang?.pinyin" :title="t('ime.words')" :desc="wordsDesc" inset>
      <n-button @click="managing = true">{{ t('ime.wordsManage') }}</n-button>
    </detail-row>
    <template v-if="lang?.pinyin" #body>
      <words-dialog v-model:show="managing" />
    </template>
  </detail-section>
</template>

<style scoped>
.sel {
  width: 240px;
}
</style>
