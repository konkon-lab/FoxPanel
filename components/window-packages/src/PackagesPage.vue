<!-- 依赖管理：标题行(全部更新、应用更改、手动添加、刷新)；通栏表格 组件 / 本地版本 / 目标版本 / 操作。
     每个组合包占一行(包名和组件数)，更换版本和移除均以整个组合包为单位执行；不能使用的包各占一行，版本旁标「不能使用」，点名字打开组件页的「不能使用」。
     从 npm 安装的组件可选择仓库中能用于当前程序的版本(新版本在前；不能用于当前程序的附原因，不能选)，「全部更新」将各组件更新至其中最新的版本；
     修改目标版本或选择「移除」后该行标记为已更改，点击「修改」或「应用更改」后生效；开发文件夹中的组件不可在此修改，保护名单内的组件不提供「移除」 -->
<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { NButton, NDropdown, NSelect } from 'naive-ui';
import { Check, Plus, RefreshCcw, Rocket } from '@lucide/vue';
import { fox, locale, store, textOf } from '@konkon-lab/foxpanel-window';
import { t } from './i18n.ts';
import type { ComponentRow, MarketVersion } from '@konkon-lab/foxpanel-sdk';
import { comps } from '../../_shared/window/components-service.ts';
import { listText } from '../../_shared/window/i18n.ts';
import { BROKEN_KEY, failureText, reasonText, versionLabel } from '../../_shared/window/unusable.ts';
import { applyChange, changeTo, entriesOf, isLatest, REMOVE, targetValues, updateOf, valueOf, type Change, type Entry } from './targets.ts';
import ActionHead from '../../_shared/window/ActionHead.vue';
import AskDialog from '../../_shared/window/AskDialog.vue';
import IconAction from '../../_shared/window/IconAction.vue';
import InstallFloat from '../../_shared/window/InstallFloat.vue';

// 组件管理提供的显示名、打开详情、安装流程和错误
const nameOf = (r: ComponentRow): string => comps.value?.nameOf(r) ?? r.id;
const pending = computed(() => comps.value?.pending ?? null);
const installMenu = computed(() => [...comps.value?.installMenu ?? []]);
const onInstallMenu = (key: string): void => comps.value?.install(key);
const confirmInstall = (ok: boolean): void => void comps.value?.confirm(ok);
const lastError = computed({
  get: () => comps.value?.error ?? '',
  set: (v: string) => { if (comps.value) comps.value.error = v; },
});

// 一行显示的名字：组合包是包名，不能使用的包是清单里的名称
function titleOf(e: Entry): string {
  if (e.broken) return textOf(e.broken.name, locale.value);
  const only = e.rows[0];
  return e.pack ? textOf(e.pack.title, locale.value) : only ? nameOf(only) : e.key;
}
// 名字后面的标识：组件 id；组合包和从 npm 装的不能使用的包是包名，其余不能使用的包是能读出的组件 id
const idOf = (e: Entry): string => (e.broken ? e.npm ?? e.ids.join(' ') : e.pack ? e.pack.name : e.key);
// 点名字：打开组件的详情；组合包打开主组件，没有主组件时打开组合包页；不能使用的包打开「不能使用」
function open(e: Entry): void {
  const id = e.pack ? e.pack.main : e.key;
  if (e.broken) comps.value?.openGroup(BROKEN_KEY);
  else if (id === null) comps.value?.openGroup(e.key);
  else comps.value?.openComponent(id);
}

const rows = computed(() => entriesOf(store.comps.rows, store.comps.packs, store.comps.unusable).sort((a, b) => titleOf(a).localeCompare(titleOf(b), locale.value)));

// npm 装的包在仓库里的版本(见 Versions)
const versions = reactive<Record<string, MarketVersion[]>>({});
async function loadVersions(): Promise<void> {
  await Promise.all([...new Set(rows.value.flatMap(e => (e.npm ? [e.npm] : [])))].map(async name => {
    const res = await fox.marketInfo(name);
    if (res.ok) versions[name] = res.pkg.versions;
  }));
}
onMounted(() => void loadVersions());
const update = (e: Entry): string | null => updateOf(e, versions);

// 各行选定而尚未执行的更改(行的 key → 更改)；目标是当前版本的行不在其中
const planned = reactive<Record<string, Change>>({});
const changed = (e: Entry): boolean => planned[e.key] !== undefined;
// 「目标版本」显示的值：选定的更改，没有时为当前版本(无法读取时为 null)
function targetOf(e: Entry): string | null {
  const change = planned[e.key];
  return change ? valueOf(change) : e.version;
}
function choose(e: Entry, value: string): void {
  const change = changeTo(e, value);
  if (change) planned[e.key] = change;
  else delete planned[e.key];
}
// 已更改的行：版本下拉的边线和文字用强调色
const CHANGED = { peers: { InternalSelection: { border: '1px solid var(--accent)', textColor: 'var(--accent)' } } };
// 「目标版本」的各项；不能用于当前程序的版本附原因，不能选
const options = (e: Entry): { value: string; label: string; disabled: boolean }[] => targetValues(e, versions).map(({ value: v, reason }) => ({
  value: v, label: v === REMOVE ? t('pk.remove') : v === e.version ? t('pk.current', { v }) : versionLabel({ version: v, reason }), disabled: reason !== null,
}));
const changes = computed(() => rows.value.filter(changed));
const updatable = computed(() => rows.value.filter(e => update(e) !== null));

// 已更改的行：更换版本时直接安装；含移除操作时先确认(组合包列出其包含的全部组件，不能使用的组合包列出组件 id)
const confirming = ref<Entry[]>([]);
const showConfirm = computed({ get: () => confirming.value.length > 0, set: v => { if (!v) confirming.value = []; } });
const removing = computed(() => confirming.value.filter(e => targetOf(e) === REMOVE));
function removedName(e: Entry): string {
  const members = e.broken ? e.ids : e.rows.map(nameOf);
  return e.pack || members.length > 1 ? t('pk.packList', { name: titleOf(e), list: listText(members) }) : titleOf(e);
}
const confirmBody = computed(() => t('pk.removeConfirm', { list: listText(removing.value.map(removedName)) }));
const busy = ref(false);
function apply(list: Entry[]): void {
  if (!list.length) return;
  if (list.some(e => targetOf(e) === REMOVE)) confirming.value = list;
  else void run(list);
}
async function run(list: readonly Entry[]): Promise<void> {
  busy.value = true;
  for (const e of list) {
    const change = planned[e.key];
    if (!change) continue;
    const res = await applyChange(change);
    if (!res.ok) lastError.value = failureText(res);
    delete planned[e.key];
  }
  busy.value = false;
}
async function confirmApply(): Promise<void> {
  const list = confirming.value;
  confirming.value = [];
  await run(list);
}
// 全部更新：将从 npm 安装的组件更新至能用于当前程序的最新版本
function updateAll(): void {
  for (const e of updatable.value) {
    const to = update(e);
    if (to !== null) choose(e, to);
  }
  void run(updatable.value);
}
</script>

<template>
  <div class="view">
    <action-head :title="t('pk.title')">
      <icon-action :title="t('pk.updateAll')" :disabled="busy || !updatable.length" @click="updateAll"><rocket :size="18" /></icon-action>
      <icon-action :title="t('pk.apply')" :disabled="busy || !changes.length" @click="apply(changes)"><check :size="18" /></icon-action>
      <n-dropdown trigger="click" :options="installMenu" placement="bottom-end" @select="onInstallMenu">
        <icon-action :title="t('pk.add')"><plus :size="18" /></icon-action>
      </n-dropdown>
      <icon-action :title="t('pk.refresh')" @click="loadVersions"><refresh-ccw :size="18" /></icon-action>
    </action-head>

    <main class="page">
      <div class="float">
        <install-float :pending="pending" :error="lastError" @confirm="confirmInstall" @dismiss="lastError = ''" />
      </div>

      <table class="pkgs">
        <colgroup><col><col style="width: 18%"><col style="width: 24%"><col style="width: 14%"></colgroup>
        <thead><tr><th>{{ t('pk.component') }}</th><th>{{ t('pk.version') }}</th><th>{{ t('pk.target') }}</th><th>{{ t('pk.actions') }}</th></tr></thead>
        <tbody>
          <tr v-for="e in rows" :key="e.key" class="pkg">
            <td>
              <button type="button" class="name" @click="open(e)">{{ titleOf(e) }}</button>
              <span v-if="e.pack" class="count">{{ t('pk.packCount', { n: e.rows.length }) }}</span>
              <span class="id">{{ idOf(e) }}</span>
            </td>
            <td class="mono">
              {{ e.version ?? '—' }}
              <span v-if="e.broken" class="bad" :title="reasonText(e.broken.reason)"> ({{ t('comp.unusable.title') }})</span>
              <template v-if="e.dev"> ({{ t('pk.devFolder') }})</template>
              <span v-else-if="update(e)" class="new"> ({{ t('pk.outdated') }})</span>
              <span v-else-if="isLatest(e, versions)" class="dim"> ({{ t('pk.latest') }})</span>
            </td>
            <td>
              <span v-if="e.dev" class="dim">—</span>
              <n-select
                v-else class="sel mono" size="small" :theme-overrides="changed(e) ? CHANGED : {}" :value="targetOf(e)" :options="options(e)"
                :consistent-menu-width="false" placement="bottom-start" :aria-label="t('pk.targetOf', { name: titleOf(e) })" @update:value="(v: string) => choose(e, v)"
              />
            </td>
            <td>
              <span v-if="e.dev" class="dim">—</span>
              <n-button v-else size="small" :disabled="busy || !changed(e)" @click="apply([e])">{{ t('pk.modify') }}</n-button>
            </td>
          </tr>
        </tbody>
      </table>
    </main>

    <ask-dialog v-model:show="showConfirm" :title="t('pk.apply')" :body="confirmBody" :ok="t('pk.apply')" danger @ok="confirmApply" />
  </div>
</template>

<style scoped>
.view {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.page {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: auto;
}
/* 滚动时固定于表头(44px)下方居中；高度为 0，不推开表格 */
.float {
  position: sticky;
  top: 52px;
  z-index: 2;
  width: min(560px, calc(100% - 48px));
  height: 0;
  margin: 0 auto;
}
.pkgs {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}
th {
  position: sticky;
  top: 0;
  z-index: 1;
  height: 44px;
  padding: 0 16px;
  background: var(--page-bg);
  border-bottom: 1px solid var(--line);
  font-family: Consolas, monospace;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.1em;
  color: var(--text-secondary);
}
td {
  height: 52px;
  padding: 0 16px;
  border-bottom: 1px dashed var(--line);
  white-space: nowrap;
}
th:first-child,
td:first-child {
  padding-left: 32px;
}
.pkg:hover {
  background: var(--hover-bg);
}
.name {
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.name:hover {
  color: var(--accent);
}
.count {
  margin-left: 8px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--hover-bg);
  font-size: 12px;
}
.id {
  margin-left: 6px;
  font-family: Consolas, monospace;
  font-size: 11px;
  letter-spacing: 0.02em;
  color: var(--text-secondary);
}
.mono {
  font-family: Consolas, monospace;
  font-size: 13px;
}
.dim {
  color: var(--text-secondary);
}
.new {
  color: var(--accent);
}
.bad {
  color: var(--error);
  cursor: help;
}
.sel {
  width: 180px;
}
</style>
