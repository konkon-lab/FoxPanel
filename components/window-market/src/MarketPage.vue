<!-- 市场页：标题行(刷新)；左栏按类别(各种形式和组合包)、状态(未安装 / 已安装 / 可更新)、纯数据筛选，带数量；右边搜索、排序和卡片
     (名字和已安装 / 可更新 / 不能使用标记、作者、版本、更新时间、简介、类别、纯数据、月下载量；按钮是安装、更新或打开)。
     没有适用于当前程序的版本时，卡片上写明原因，不能安装。
     组合包一张卡片：包名、包简介、成员表(组件名和形式，标注主组件)、「组合包 · N 个组件」。
     安装前显示确认框(许可证、发布者、版本、被替换的版本、组合包的各组件、含程序的提示、选择较早版本的原因、不能安装的原因)；更改版本后按该版本显示 -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { NButton, NSelect } from 'naive-ui';
import { Download, Package, Puzzle, RefreshCcw, Search } from '@lucide/vue';
import { fox, locale, store } from '@konkon-lab/foxpanel-window';
import type { MarketItem, MarketPackage } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { blockText, earlierText } from './block-text.ts';
import { cardOf, categoryCounts, found, membersOf, replacedVersion, shownBy, STATES, type Card, type CardSource, type Category, type State, type Target } from './cards.ts';
import { query } from './place.ts';
import { comps } from '../../_shared/window/components-service.ts';
import { formText } from '../../_shared/window/i18n.ts';
import { failureText, reasonText, versionLabel } from '../../_shared/window/unusable.ts';
import ActionHead from '../../_shared/window/ActionHead.vue';
import DialogBox from '../../_shared/window/DialogBox.vue';
import IconAction from '../../_shared/window/IconAction.vue';
import TagLabel from '../../_shared/window/TagLabel.vue';

const stateName = (st: State): string => t(`mk.state.${st}`);
const categoryName = (k: Category): string => (k === 'pack' ? t('mk.pack') : formText(k));

const DAY_MS = 86_400_000;   // 一天的毫秒数

const items = ref<MarketItem[]>([]);
const loading = ref(false);     // 正在读列表
const failed = ref('');         // 读列表的错误
const form = ref<Category | ''>('');
const state = ref<State | ''>('');
const dataOnly = ref(false);
const sort = ref<'downloads' | 'date' | 'name'>('downloads');
const working = ref<string | null>(null);   // 正在装的包
const error = ref('');          // 读包详情或安装的错误

async function load(refresh: boolean): Promise<void> {
  loading.value = true;
  failed.value = '';
  const r = await fox.marketSearch(refresh);
  loading.value = false;
  if (r.ok) items.value = r.items;
  else failed.value = r.error;
}
onMounted(() => void load(false));

const sorts = computed(() => [
  { value: 'downloads', label: t('mk.sortDownloads') },
  { value: 'date', label: t('mk.sortDate') },
  { value: 'name', label: t('mk.sortName') },
]);

// 全部卡片
const src = computed<CardSource>(() => ({ rows: store.comps.rows, packs: store.comps.packs, unusable: store.comps.unusable, locale: locale.value }));
const cards = computed<Card[]>(() => items.value.map(item => cardOf(item, src.value)));

// 搜索：显示名、包名、发布者、简介、组合包里组件的名字里有这段字(不分大小写)
const searched = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? cards.value.filter(c => found(c, q)) : cards.value;
});
// 左栏的筛选项和数量(按搜索之后的结果数)；组合包既算「组合包」也算它含的各种形式
const formCounts = computed(() => categoryCounts(searched.value));
const stateCounts = computed(() => {
  const n: Record<State, number> = { notInstalled: 0, installed: 0, updatable: 0 };
  for (const c of searched.value) n[c.state]++;
  return n;
});
const dataCount = computed(() => searched.value.filter(c => c.dataOnly).length);

const shown = computed(() => {
  const filter = { category: form.value, state: state.value, dataOnly: dataOnly.value };
  const list = searched.value.filter(c => shownBy(c, filter));
  if (sort.value === 'date') return [...list].sort((a, b) => b.item.date.localeCompare(a.item.date));
  if (sort.value === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name, locale.value));
  return list;
});

// 组件来源的显示名：主机名
const source = computed(() => {
  try {
    return new URL(store.settings.components.market.registry).hostname;
  } catch {
    return store.settings.components.market.registry;
  }
});

// 更新时间：几天前
const rtf = computed(() => new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto' }));
function ago(date: string): string {
  const days = Math.round((Date.parse(date) - Date.now()) / DAY_MS);
  if (!Number.isFinite(days)) return '';
  if (days > -30) return rtf.value.format(days, 'day');
  if (days > -365) return rtf.value.format(Math.round(days / 30), 'month');
  return rtf.value.format(Math.round(days / 365), 'year');
}
const count = (n: number): string => n.toLocaleString(locale.value);

// 安装确认：读取包详情(许可证、不能安装的原因)；对话框关闭动画结束后清除内容
interface Confirm {
  item: MarketItem;
  pkg: MarketPackage;       // 所选版本的详情
  reading: string | null;   // 改选的版本，正在读取它的详情；没有时为 null
  failed: string;           // 读取改选的版本时的错误；仍显示此前的版本
}
const confirming = ref<Confirm | null>(null);
const show = ref(false);
async function ask(i: MarketItem): Promise<void> {
  error.value = '';
  working.value = i.name;
  const r = await fox.marketInfo(i.name, i.version);
  working.value = null;
  if (r.ok) {
    confirming.value = { item: i, pkg: r.pkg, reading: null, failed: '' };
    show.value = true;
  } else error.value = r.error;
}
// 改选版本：读取该版本的详情；读取期间再改选别的版本时，前一次的结果不用
async function pick(version: string): Promise<void> {
  const c = confirming.value;
  if (!c) return;
  c.reading = version;
  c.failed = '';
  const r = await fox.marketInfo(c.item.name, version);
  if (c.reading !== version) return;
  c.reading = null;
  if (r.ok) c.pkg = r.pkg;
  else c.failed = r.error;
}
const versionOptions = computed(() => (confirming.value?.pkg.versions ?? []).map(v => ({ value: v.version, label: versionLabel(v), disabled: v.reason !== null })));
const earlier = computed(() => (confirming.value ? earlierText(confirming.value.pkg) : null));
const replaces = computed(() => (confirming.value ? replacedVersion(confirming.value.item, src.value) : null));
// 确认框的标题：同卡片上的名字
const confirmName = computed(() => (confirming.value ? cardOf(confirming.value.item, src.value).name : ''));
// 要装的这个版本的内容；没有合格的内容时为 null
const content = computed(() => confirming.value?.pkg.content ?? null);
// 确认框里组合包的各组件(按要装的这个版本)；单组件包为空
const members = computed(() => (content.value?.kind === 'pack' ? membersOf(content.value.pack, src.value) : []));
const codeMembers = computed(() => members.value.filter(m => m.code).length);

// 打开已安装的组件或组合包的详情，不能使用的包打开「不能使用」；组件管理没有启用时页面上没有对应的按钮
function go(to: Target | null): void {
  if (!to) return;
  if ('component' in to) comps.value?.openComponent(to.component);
  else comps.value?.openGroup(to.group);
}

async function install(): Promise<void> {
  const c = confirming.value;
  if (!c) return;
  show.value = false;
  working.value = c.item.name;
  const r = await fox.compNpm({ op: 'add', name: c.item.name, version: c.pkg.version });
  working.value = null;
  if (!r.ok) error.value = failureText(r);
}
</script>

<template>
  <div class="view">
    <action-head :title="t('mk.title')">
      <icon-action :title="t('mk.refresh')" :disabled="loading" @click="load(true)"><refresh-ccw :size="18" /></icon-action>
    </action-head>

    <main class="page">
      <aside class="filter" :aria-label="t('mk.filters')">
        <h2>{{ t('mk.category') }}</h2>
        <button type="button" class="f" :aria-pressed="form === ''" @click="form = ''">{{ t('mk.all') }}<small>{{ searched.length }}</small></button>
        <button v-for="k in formCounts" :key="k.key" type="button" class="f" :aria-pressed="form === k.key" @click="form = form === k.key ? '' : k.key">
          {{ categoryName(k.key) }}<small>{{ k.count }}</small>
        </button>
        <h2>{{ t('mk.status') }}</h2>
        <button v-for="st in STATES" :key="st" type="button" class="f" :aria-pressed="state === st" @click="state = state === st ? '' : st">
          {{ stateName(st) }}<small>{{ stateCounts[st] }}</small>
        </button>
        <h2>{{ t('mk.other') }}</h2>
        <button type="button" class="f" :aria-pressed="dataOnly" @click="dataOnly = !dataOnly">{{ t('mk.dataOnly') }}<small>{{ dataCount }}</small></button>
      </aside>
      <div class="content">
        <div class="tools">
          <label class="search">
            <search :size="14" aria-hidden="true" />
            <input v-model="query" type="search" :placeholder="t('mk.search')" :aria-label="t('mk.search')">
          </label>
          <n-select v-model:value="sort" class="sel" :options="sorts" :aria-label="t('mk.sort')" />
        </div>
        <p class="summary meta">
          <template v-if="loading">{{ t('mk.loading') }}</template>
          <template v-else-if="failed">{{ t('mk.failed', { error: failed }) }}</template>
          <template v-else>{{ t('mk.count', { n: shown.length, source }) }}</template>
        </p>
        <p v-if="error" class="error" @click="error = ''">{{ error }}</p>

        <div v-if="shown.length" class="grid">
          <article v-for="{ item, body, name, desc, dataOnly: plain, installed, open, state: st, broken, reason } in shown" :key="item.name" class="card">
            <div class="top">
              <span class="icon" aria-hidden="true"><package v-if="body.kind === 'pack'" :size="20" /><puzzle v-else :size="20" /></span>
              <div class="who">
                <h2>
                  <button v-if="open && comps" type="button" class="name" @click="go(open)">{{ name }}</button>
                  <template v-else>{{ name }}</template>
                  <tag-label v-if="broken" class="mark" tone="bad">{{ t('comp.unusable.title') }}</tag-label>
                  <tag-label v-else-if="st !== 'notInstalled'" class="mark" :tone="st === 'updatable' ? 'live' : 'ok'">{{ stateName(st) }}</tag-label>
                </h2>
                <p class="sub">{{ item.publisher }} · {{ st === 'updatable' && installed !== null ? `${installed} → ${item.version}` : item.version }} · {{ ago(item.date) }}</p>
              </div>
            </div>
            <p class="desc">{{ desc }}</p>
            <p v-if="reason" class="warn">{{ reasonText(reason) }}</p>
            <ul v-if="body.kind === 'pack'" class="members" :aria-label="t('mk.packTag', { n: body.members.length })">
              <li v-for="m in body.listed" :key="m.id">
                <span class="mname">{{ m.name }}<small v-if="m.main" class="main">{{ t('mk.packMain') }}</small></span>
                <span class="mform">{{ m.category }}</span>
              </li>
              <li v-if="body.more" class="rest">{{ t('mk.packMore', { n: body.more }) }}</li>
            </ul>
            <div class="foot">
              <span class="tags">
                <tag-label>{{ body.kind === 'pack' ? t('mk.packTag', { n: body.members.length }) : body.category }}</tag-label>
                <tag-label v-if="plain" tone="ok">{{ t('mk.dataOnly') }}</tag-label>
                <span class="dl"><download :size="12" aria-hidden="true" />{{ t('mk.perMonth', { n: count(item.downloads) }) }}</span>
              </span>
              <n-button v-if="working === item.name" size="small" loading disabled>{{ t('mk.working') }}</n-button>
              <template v-else-if="st === 'installed'"><n-button v-if="comps" size="small" @click="go(open)">{{ t('mk.open') }}</n-button></template>
              <n-button v-else-if="st === 'updatable'" size="small" type="primary" :disabled="working !== null" @click="ask(item)">{{ t('mk.updateShort') }}</n-button>
              <n-button v-else size="small" type="primary" :disabled="working !== null || reason !== null" @click="ask(item)">{{ t('mk.install') }}</n-button>
            </div>
          </article>
        </div>
        <p v-else-if="!loading && !failed" class="none">{{ t('mk.empty') }}</p>
      </div>
    </main>

    <dialog-box v-model:show="show" :title="t('mk.installTitle', { name: confirmName })" width="480px" @after-leave="confirming = null">
      <div v-if="confirming" class="body">
        <p class="meta">{{ t('mk.from', { pkg: confirming.item.name, license: confirming.pkg.license || '—', who: confirming.item.publisher || '—' }) }}</p>
        <div class="pick">
          {{ t('mk.version') }}
          <n-select
            class="version" :value="confirming.reading ?? confirming.pkg.version" :options="versionOptions" :loading="confirming.reading !== null"
            :consistent-menu-width="false" placement="bottom-start" :aria-label="t('mk.version')" @update:value="pick"
          />
        </div>
        <p v-if="confirming.failed" class="warn">{{ confirming.failed }}</p>
        <p v-if="earlier !== null" class="warn">{{ earlier }}</p>
        <p v-if="replaces !== null" class="meta">{{ t('comp.replaces', { version: replaces }) }}</p>
        <template v-if="members.length">
          <p class="meta">{{ t('mk.packMembers', { n: members.length }) }}</p>
          <ul class="members">
            <li v-for="m in members" :key="m.id">
              <span class="mname">{{ m.name }}<small v-if="m.main" class="main">{{ t('mk.packMain') }}</small></span>
              <span class="mform">{{ m.category }}</span>
            </li>
          </ul>
        </template>
        <p v-if="confirming.pkg.blocked" class="warn">{{ blockText(confirming.item, confirming.pkg) }}</p>
        <p v-else-if="codeMembers" class="warn">{{ t('mk.packCode', { n: codeMembers }) }}</p>
        <p v-else-if="content?.kind === 'component' && content.component.code" class="warn">{{ t('comp.codeWarn') }}</p>
      </div>
      <template #actions>
        <n-button quaternary @click="show = false">{{ t('comp.cancel') }}</n-button>
        <n-button type="primary" :disabled="confirming?.reading !== null || confirming.pkg.blocked !== null" @click="install">{{ t('comp.confirmInstall') }}</n-button>
      </template>
    </dialog-box>
  </div>
</template>

<style scoped>
.view {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.page {
  flex: 1;
  min-height: 0;
  display: flex;
  background: var(--page-bg);
}
.filter {
  width: 220px;
  flex: none;
  box-sizing: border-box;
  padding: 16px 12px 24px;
  border-right: 1px solid var(--line);
  background: var(--surface);
  overflow: auto;
}
.filter h2 {
  margin: 16px 12px 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}
.filter h2:first-child {
  margin-top: 4px;
}
.f {
  width: 100%;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.f:hover {
  background: var(--hover-bg);
}
.f[aria-pressed='true'] {
  background: var(--accent-tint);
  color: var(--accent);
  font-weight: 600;
}
.f small {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-secondary);
}
.f[aria-pressed='true'] small {
  color: var(--accent);
}
.content {
  flex: 1;
  min-width: 0;
  overflow: auto;
}
.mark {
  margin-left: 8px;
  vertical-align: 1px;
}
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 16px 24px 0;
}
.search {
  flex: 1 1 280px;
  min-width: 0;
  height: 34px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  border: 1px solid var(--control-border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text-secondary);
}
.search:focus-within {
  border-color: var(--accent);
}
.search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  padding: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
}
.sel {
  width: 140px;
}
/* 列表上方的一行：读取的情况或数量和来源 */
.summary {
  margin: 0;
  padding: 12px 24px 0;
}
.error {
  margin: 12px 24px 0;
  padding: 10px 16px;
  border: 1px solid var(--warning-line);
  border-radius: var(--radius);
  background: var(--warning-bg);
  color: var(--warning);
  white-space: pre-wrap;
  cursor: pointer;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
  padding: 16px 24px 32px;
}
.card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 172px;
  box-sizing: border-box;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--surface);
}
.top {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.icon {
  width: 40px;
  height: 40px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: var(--radius);
  background: var(--accent-tint);
  color: var(--accent);
}
.who {
  min-width: 0;
  flex: 1;
}
.card h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.4;
}
.name {
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.name:hover {
  color: var(--accent);
}
.sub {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.desc {
  flex: 1;
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card .warn {
  margin: 0;
  font-size: 13px;
}
/* 组合包的成员表：每行组件名和形式 */
.members {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  font-size: 12px;
}
.members li {
  min-height: 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px;
}
.members li + li {
  border-top: 1px solid var(--line);
}
.mname {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.main {
  margin-left: 6px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--accent-tint);
  color: var(--accent);
  font-size: 11px;
}
.mform,
.rest {
  flex: none;
  color: var(--text-secondary);
  white-space: nowrap;
}
.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dl {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.none {
  margin: 48px 24px;
  text-align: center;
  color: var(--text-secondary);
}
/* 安装确认框的正文 */
.body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.body .meta {
  margin: 0;
}
.pick {
  display: flex;
  align-items: center;
  gap: 12px;
}
.version {
  flex: 1;
}
.warn {
  margin: 4px 0 0;
  color: var(--warning);
}
</style>
