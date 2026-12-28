<!-- 个人词库对话框：打开时读出拼音记录的词，标题右边的按钮重新读出；搜索、翻页、逐个删除、清空；添加一个词(拼音按字给出，可修改)；
     导出到数据文件夹的词库文件夹、导入其中的文件；最近一次操作的结果显示在列表下方 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NButton, NInput, NSelect } from 'naive-ui';
import { ChevronLeft, ChevronRight, RefreshCw, Trash2, X } from '@lucide/vue';
import { fox } from '@konkon-lab/foxpanel-window';
import { WORDS_DIR } from './channels.ts';
import { info, wordsBusy, wordsOp } from './state.ts';
import { t } from './i18n.ts';
import { PAGE_SIZE, type UserWord } from './user-words.ts';
import AskDialog from '../../_shared/window/AskDialog.vue';
import DialogFrame from '../../_shared/window/DialogFrame.vue';

const show = defineModel<boolean>('show', { required: true });

const words = computed(() => info.words);
const query = ref('');
const text = ref('');           // 要添加的词
const code = ref('');           // 它的拼音
const codeEdited = ref(false);  // 拼音由用户改过：不再以按字给出的拼音覆盖
const file = ref<string | null>(null);   // 要导入的文件
const asking = ref(false);      // 正在确认清空

const pages = computed(() => Math.max(1, Math.ceil(words.value.matched / PAGE_SIZE)));
const files = computed(() => words.value.files.map(name => ({ value: name, label: name })));
const fresh = ref(false);       // 这次打开后主进程部分已开始读出：之前状态里的结果属于上一次打开，不显示

// 最近一次读写操作的结果：失败的原因，或导出、添加、导入做成的事；主进程部分在这类操作开始时清除，执行中不显示
const message = computed(() => {
  if (!fresh.value || wordsBusy.value) return null;
  const { error, done } = words.value;
  if (error) return { text: t(`ime.wordsErr.${error}`), bad: true };
  switch (done?.kind) {
    case 'exported': return { text: t('ime.wordsSaved', { file: done.file }), bad: false };
    case 'added': return { text: t('ime.wordsAdded', { word: done.text }), bad: false };
    case 'imported': return { text: t('ime.wordsImported', { n: done.count.toLocaleString() }), bad: false };
    default: return null;
  }
});

// 打开时读出词库，列表回到第一页、不带筛选
watch(show, open => {
  if (!open) return;
  query.value = '';
  text.value = '';
  code.value = '';
  codeEdited.value = false;
  fresh.value = false;
  wordsOp({ op: 'view', query: '', page: 0 });
  wordsOp({ op: 'load' });
});
// 打开时发出的 load 开始执行(状态变为忙碌)之后，状态里的结果才属于这次打开
watch(wordsBusy, busy => { if (busy) fresh.value = true; });

// 重新读出词库和词库文件夹里的文件：读取失败之后、往文件夹里放入文件之后、键盘上又选过词之后使用
const reload = (): void => wordsOp({ op: 'load' });

// 导入的文件默认选最新的一个；选中的文件不在了时改选
watch(() => words.value.files, list => {
  if (file.value === null || !list.includes(file.value)) file.value = list[0] ?? null;
}, { immediate: true });

function search(value: string): void {
  query.value = value;
  wordsOp({ op: 'view', query: value, page: 0 });
}

function turn(by: -1 | 1): void {
  wordsOp({ op: 'view', query: query.value, page: words.value.page + by });
}

// 要添加的词变了：请主进程部分按字给出拼音
function typed(value: string): void {
  text.value = value;
  codeEdited.value = false;
  code.value = '';
  if (value.trim()) wordsOp({ op: 'reading', text: value });
}
watch(() => words.value.reading, reading => {
  if (reading && !codeEdited.value && reading.text === text.value.trim()) code.value = reading.code;
});

function editCode(value: string): void {
  code.value = value;
  codeEdited.value = true;
}

function add(): void {
  if (text.value.trim()) wordsOp({ op: 'add', text: text.value, code: code.value });
}

const remove = (word: UserWord): void => wordsOp({ op: 'remove', words: [{ text: word.text, code: word.code }] });
</script>

<template>
  <dialog-frame v-model:show="show" :label="t('ime.words')" width="640px" :auto-focus="false">
    <div class="book">
      <header>
        <h2>{{ t('ime.words') }}</h2>
        <span class="grow" />
        <button type="button" class="reload" :disabled="wordsBusy" :aria-label="t('ime.wordsReload')" :title="t('ime.wordsReload')" @click="reload"><refresh-cw :size="16" /></button>
        <button type="button" class="close" :aria-label="t('ime.wordsClose')" :title="t('ime.wordsClose')" @click="show = false"><x :size="18" /></button>
      </header>
      <p class="hint">{{ t('ime.wordsHint') }}</p>

      <div class="add">
        <n-input class="word" :value="text" :placeholder="t('ime.wordsText')" :aria-label="t('ime.wordsText')" @update:value="typed" @keydown.enter="add" />
        <n-input class="code" :value="code" :placeholder="t('ime.wordsCodeHint')" :aria-label="t('ime.wordsCode')" @update:value="editCode" @keydown.enter="add" />
        <n-button type="primary" :disabled="!text.trim() || wordsBusy" @click="add">{{ t('ime.wordsAdd') }}</n-button>
      </div>

      <n-input class="search" :value="query" clearable :placeholder="t('ime.wordsSearch')" :aria-label="t('ime.wordsSearch')" @update:value="search" />

      <div class="list" role="table" :aria-label="t('ime.words')">
        <div class="row head" role="row">
          <span role="columnheader">{{ t('ime.wordsText') }}</span>
          <span role="columnheader">{{ t('ime.wordsCode') }}</span>
          <span class="count" role="columnheader">{{ t('ime.wordsUsed') }}</span>
          <span />
        </div>
        <div v-for="w in words.items" :key="`${w.code}\t${w.text}`" class="row" role="row">
          <span class="text" role="cell">{{ w.text }}</span>
          <span class="pinyin" role="cell">{{ w.code }}</span>
          <span class="count" role="cell">{{ w.count }}</span>
          <button
            type="button" class="del" :disabled="wordsBusy" :aria-label="t('ime.wordsRemove', { word: w.text })" :title="t('ime.wordsRemove', { word: w.text })"
            @click="remove(w)"
          ><trash-2 :size="15" /></button>
        </div>
        <p v-if="words.loaded && !words.items.length" class="none">{{ t(words.total ? 'ime.wordsNone' : 'ime.wordsEmpty') }}</p>
      </div>

      <div class="pager">
        <span>{{ t('ime.wordsPage', { page: words.page + 1, pages, n: words.matched.toLocaleString() }) }}</span>
        <button type="button" class="turn" :disabled="words.page <= 0" :aria-label="t('ime.wordsPrev')" :title="t('ime.wordsPrev')" @click="turn(-1)"><chevron-left :size="16" /></button>
        <button type="button" class="turn" :disabled="words.page + 1 >= pages" :aria-label="t('ime.wordsNext')" :title="t('ime.wordsNext')" @click="turn(1)"><chevron-right :size="16" /></button>
      </div>

      <p v-if="message" class="message" :class="{ bad: message.bad }" role="status">{{ message.text }}</p>

      <footer>
        <n-button :disabled="wordsBusy || !words.total" @click="wordsOp({ op: 'export' })">{{ t('ime.wordsExport') }}</n-button>
        <n-select
          v-model:value="file" class="file" :options="files" :placeholder="t('ime.wordsNoFile')" :disabled="!files.length"
          :aria-label="t('ime.wordsFile')"
        />
        <n-button :disabled="wordsBusy || file === null" @click="file !== null && wordsOp({ op: 'import', file })">{{ t('ime.wordsImport') }}</n-button>
        <n-button quaternary @click="fox.openDataDir(WORDS_DIR)">{{ t('ime.wordsFolder') }}</n-button>
        <span class="grow" />
        <n-button type="error" quaternary :disabled="wordsBusy || !words.total" @click="asking = true">{{ t('ime.wordsClear') }}</n-button>
      </footer>
    </div>
  </dialog-frame>
  <ask-dialog
    v-model:show="asking" :title="t('ime.wordsClearTitle')" :body="t('ime.wordsClearBody', { n: words.total.toLocaleString() })"
    :ok="t('ime.wordsClear')" danger @ok="wordsOp({ op: 'clear' })"
  />
</template>

<style scoped>
.book {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 24px;
}
header {
  display: flex;
  align-items: center;
  gap: 4px;
}
h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.close,
.reload,
.del,
.turn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.close:hover,
.reload:hover:not(:disabled),
.del:hover:not(:disabled),
.turn:hover:not(:disabled) {
  background: var(--hover-bg);
  color: var(--text);
}
.reload:disabled,
.del:disabled,
.turn:disabled {
  opacity: 0.35;
  cursor: default;
}
.hint {
  margin: -6px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}
.add {
  display: flex;
  gap: 8px;
}
.add .word {
  flex: 2;
}
.add .code {
  flex: 3;
}
.list {
  height: 320px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.row {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) 64px 36px;
  align-items: center;
  column-gap: 12px;
  min-height: 36px;
  padding: 0 4px 0 12px;
  border-top: 1px solid var(--line);
  font-size: 14px;
}
.row.head {
  position: sticky;
  top: 0;
  border-top: 0;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  font-size: 12px;
  color: var(--text-secondary);
}
.row.head + .row {
  border-top: 0;
}
.text,
.pinyin {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
}
.pinyin {
  color: var(--text-secondary);
  font-family: Consolas, monospace;
  font-size: 13px;
}
.count {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.none {
  margin: 0;
  padding: 48px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
}
.pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  font-size: 13px;
  color: var(--text-secondary);
}
.pager span {
  margin-right: 8px;
}
.message {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}
.message.bad {
  color: var(--warning);
}
footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.file {
  width: 220px;
}
.grow {
  flex: 1;
}
</style>
