<!-- 组件详情：标题行(启用 / 选用 / 停用、保存设置、重命名、卸载、安装组件)；版本和链接；提示条(加载出错、必需的服务、
     选用的组件、依赖链上未填写的密钥、提供的服务、未显示于本面板的部件等)；设置各节和选用的组件各一节(它的设置，没有可列的设置项时没有这一节)，修改均记入草稿，保存设置时一并提交；
     其他组件添加的节(components 服务的登记表 sections) -->
<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { NButton, NModal } from 'naive-ui';
import { Check, Pencil, Play, Square, Trash2 } from '@lucide/vue';
import { beforeNavigate, fox, isVisible, locale, openPage, store, textOf, windows } from '@konkon-lab/foxpanel-window';
import type { ComponentForm, ComponentRow, SettingDef } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { chosenSections, distinctPicks, pickedRows, pickKey, pickLoaded, picksReady, saveSteps, serviceNotices, slotNotices, useChosen, type SlotNotice } from './chosen.ts';
import { chosenNameOfId, nameOf, packRows } from './comp-tree.ts';
import type { HeadAction } from './head-action.ts';
import { lastError, patch, removePack, run } from './ops.ts';
import { sections as addedSections } from './sections.ts';
import { openComponent, PAGE, select, selection } from './selection.ts';
import { inSettings } from './settings.ts';
import { clone, same, writeDraft } from './values.ts';
import { errorText } from '../../_shared/util.ts';
import ConfigRow from './ConfigRow.vue';
import MemberRow from './MemberRow.vue';
import PackFacts from './PackFacts.vue';
import PackRemove from './PackRemove.vue';
import PaneView from './PaneView.vue';
import AskDialog from '../../_shared/window/AskDialog.vue';
import DetailRow from '../../_shared/window/DetailRow.vue';
import DetailSection from '../../_shared/window/DetailSection.vue';
import Notice from '../../_shared/window/Notice.vue';
import { formName, formNameIn } from '../../_shared/window/i18n.ts';
import { keyed } from '../../_shared/window/keyed.ts';
import { chosenName, packOf } from '../../_shared/window/packs.ts';
import { hasProtected, isProtected } from '../../_shared/window/protect.ts';

const props = defineProps<{ row: ComponentRow }>();

const rowOf = (id: string | null): ComponentRow | undefined => store.comps.rows.find(r => r.id === id);

// 草稿：切换组件或保存后重新获取
const draft = reactive<Record<string, unknown>>({});
// secret 的草稿：输入了新值(空字符串 = 清除)才有
const secretDraft = reactive<Record<string, string>>({});
// 选用的组件(清单的 provider 设置项)：chosen 取草稿中这些设置项的值，下拉选择变更时下方对应的设置节随之切换，同一组件仅一节；
// 其设置草稿(chosenDraft)与本组件草稿一并保存，下拉中已取消选择的组件草稿仍保留；chosenChanges 为各草稿中待提交的改动
const {
  rows: chosen, changes: chosenChanges, valuesOf: chosenDraft, dirtyOf: chosenDirty, set: setChosen, reset: resetChosen,
} = useChosen(() => props.row, draft, () => store.comps.rows);
function resetDraft(): void {
  for (const k of Object.keys(draft)) delete draft[k];
  for (const k of Object.keys(secretDraft)) delete secretDraft[k];
  Object.assign(draft, clone(props.row.config));
  resetChosen();
}
watch(() => props.row.id, resetDraft, { immediate: true });
const configDirty = computed(() => Object.keys(draft).filter(k => !same(draft[k], props.row.config[k])));
const dirtyKeys = computed(() => [...configDirty.value, ...Object.keys(secretDraft)]);
// 有没保存的改动：本组件的，或选用的组件的
const unsaved = computed(() => dirtyKeys.value.length > 0 || chosenChanges.value.length > 0);
const isSecret = (key: string): boolean => props.row.settings.some(d => d.key === key && d.type === 'secret');
// 修改草稿中的一项；owner 不是当前组件时忽略(切换组件时上一组件的滑块在卸载前仍会提交一次值)
function setDraft(owner: string, key: string, v: unknown): void {
  writeDraft(draft, secretDraft, props.row.id, { owner, key, value: v, secret: isSecret(key) });
}
// 设置在其他位置(仪表盘、键盘面板)被修改时：未编辑的项同步更新
watch(() => props.row.config, c => {
  for (const [k, v] of Object.entries(c)) if (!configDirty.value.includes(k)) draft[k] = clone(v);
}, { deep: true });

// 保存：密钥逐个加密保存，其余设置和选用组件的设置各自提交；失败时保留还没保存的改动。
async function saveDraft(): Promise<boolean> {
  const values = Object.fromEntries(configDirty.value.map(k => [k, draft[k]]));
  try {
    for (const step of saveSteps(props.row.id, secretDraft, values, chosenChanges.value)) {
      const ok = step.kind === 'secret' ? await run(fox.compSecret(step.id, step.key, step.value)) : await patch(step);
      if (!ok) return false;
      if (step.kind === 'secret') delete secretDraft[step.key];
    }
    resetDraft();
    return true;
  } catch (e) {
    lastError.value = errorText(e);
    return false;
  }
}

const saving = shallowRef<Promise<boolean> | null>(null);
function save(): Promise<boolean> {
  return saving.value ??= saveDraft().finally(() => { saving.value = null; });
}

// 暂存第一次跳转；取消保留草稿，保存成功或放弃才继续。
const pendingLeave = shallowRef<(() => void) | null>(null);
function finishLeave(leave: boolean): void {
  const proceed = pendingLeave.value;
  pendingLeave.value = null;
  if (leave) proceed?.();
}
async function saveAndLeave(): Promise<void> {
  finishLeave(await save());
}
onBeforeUnmount(beforeNavigate((next, proceed) => {
  if (next.page === PAGE && next.at === props.row.id) return proceed();
  if (pendingLeave.value) return;
  if (!unsaved.value && !saving.value) return proceed();
  pendingLeave.value = proceed;
  if (saving.value) void saveAndLeave();
}));

// 启用 / 停用：单选类别未在用时为「选用」，在用时「停用」表示该类别不启用任何组件；保护名单中的组件不可停用或卸载
const locked = computed(() => isProtected(props.row.id));
const power = computed<HeadAction>(() => {
  const { id, single, active, on } = props.row;
  const stop = { title: t('cp.disable'), icon: Square, disabled: locked.value };
  if (single !== undefined) {
    if (active) return { ...stop, run: () => void patch({ kind: 'none', key: single }) };
    return { title: t('cp.select'), icon: Play, run: () => void patch({ kind: 'use', id }) };
  }
  if (on) return { ...stop, run: () => void patch({ kind: 'on', id, on: false }) };
  return { title: t('cp.enable'), icon: Play, run: () => void patch({ kind: 'on', id, on: true }) };
});
// 这个组件属于的组合包、包里装着的组件；主组件的详情多一节「组合包」列出子组件
const pack = computed(() => packOf(props.row, store.comps.packs));
const packMembers = computed(() => (pack.value ? packRows(pack.value) : []));
const isMain = computed(() => pack.value?.main === props.row.id);
const packChildren = computed(() => packMembers.value.filter(r => r.id !== pack.value?.main));

const renaming = ref(false);
const removing = ref(false);
// 卸载按钮的文字：组合包内的组件为卸载整个包
const removeTitle = computed(() => {
  if (pack.value) return t(props.row.dev ? 'cp.pack.removeDev' : 'cp.pack.uninstall');
  return props.row.dev ? t('comp.removeDev') : t('comp.uninstall');
});
const actions = computed<HeadAction[]>(() => [
  power.value,
  { title: unsaved.value ? `${t('cp.save')}(${t('cp.unsaved')})` : t('cp.save'), icon: Check, disabled: !unsaved.value || !!saving.value, run: () => void save() },
  { title: t('cp.rename'), icon: Pencil, run: () => { renaming.value = true; } },
  { title: removeTitle.value, icon: Trash2, disabled: locked.value || hasProtected(packMembers.value), run: () => { removing.value = true; } },
]);
const rename = (name: string): void => void patch({ kind: 'name', id: props.row.id, name });
// 卸载(开发中的只移除文件夹登记；组合包里的组件连同整个包)；失败时停留在当前页，错误显示于右栏上方
async function remove(): Promise<void> {
  const p = pack.value;
  const gone = p ? p.ids : [props.row.id];
  const ok = p ? await removePack(p) : await run(fox.compRemove(props.row.id));
  if (ok && selection.component !== null && gone.includes(selection.component)) {
    resetDraft();
    select(null);
  }
}

const open = (url: string): void => void fox.openExternal(url);

// 其他组件添加到详情页的内容：order 小于 0 的在设置各节前面，其余在后面
const added = computed(() => keyed(addedSections.entries));
const addedBefore = computed(() => added.value.filter(x => x.order < 0));
const addedAfter = computed(() => added.value.filter(x => x.order >= 0));

// 保存着的选用关系(提示条按它画)：未选择的在提示条中注明，已选择的显示其名称；服务名和组件均相同的仅显示一次
const picks = computed(() => distinctPicks(props.row.picks ?? []));
// 保存着的选用关系里选中的组件各一行
const picked = computed(() => pickedRows(picks.value, store.comps.rows));
// 选用的组件必需的服务里没加载的
const pickedMissing = computed(() => picked.value.flatMap(r => (r.requires ?? []).filter(s => !s.on).map(service => ({ of: r, service }))));
// 依赖链上尚未填写的密钥：这个组件必需的服务、选用的组件、选用的组件必需的服务，各自没填的密钥一条
const missingSecrets = computed(() => {
  const owners = new Map<string, ComponentRow>();
  const add = (id: string | null): void => {
    const r = rowOf(id);
    if (r) owners.set(r.id, r);
  };
  for (const s of props.row.requires ?? []) add(s.id);
  for (const r of picked.value) {
    add(r.id);
    for (const s of r.requires ?? []) add(s.id);
  }
  return [...owners.values()].flatMap(owner => owner.settings.filter(d => d.type === 'secret' && !owner.secrets[d.key]).map(def => ({ owner, def })));
});
// 选用的组件各一节，列它的设置里密钥以外、显示条件满足、不在设置页改的；无可列设置项的组件不显示该节
const chosenParts = computed(() => chosenSections(chosen.value, (r, d) => isVisible(d, chosenDraft(r)) && !inSettings(r.id, d)));
const labelOf = (d: SettingDef): string => textOf(d.label, locale.value);

// 一条选用关系中选中的组件是否已加载
const loaded = (p: { id: string | null; on: boolean }): boolean => pickLoaded(p, store.comps.rows);
// 清单 provides 里各服务名的提示：保存着的选用关系没有都就绪时(没选、选中的没加载，各有自己的提示)，不显示「提供了」提示；
// 服务有几个提供者、生效的不是这个组件时，提示带一个「选用」按钮
const services = computed(() => serviceNotices(props.row, picksReady(picks.value, store.comps.rows), store.comps.rows));

// 未显示于本面板的部件的提示：写明部件的类别和当前显示它们的面板，带一个移至本面板的按钮
const slots = computed(() => slotNotices(props.row, store.comps.rows));
function slotText({ slots: list, panel }: SlotNotice): string {
  const names = new Intl.ListFormat(locale.value).format(list.map(s => formNameIn({ form: 'part', of: s.name }, store.comps.rows)));
  return panel === null ? t('cp.slotNowhere', { names }) : t('cp.slotElsewhere', { names, panel: chosenNameOfId(panel) });
}
// 各插槽逐个提交，一项失败时不再继续
async function moveSlots({ choose }: SlotNotice): Promise<void> {
  for (const p of choose) if (!await patch(p)) return;
}

// 组件正在提供的功能的说明：面板使用专用说明，部件、皮肤、数据写类别的名字
const featureText = (f: ComponentForm): string => (f === 'panel' ? t('cp.feature.panel') : t('cp.feature.named', { name: formName(props.row) }));

// 设置分节：未指定节标题时显示为「基础设置」；只显示条件满足的设置项，在设置页改的项不显示。
// 空节不显示。owner = 这些设置项属于哪个组件
const sections = computed(() => {
  const r = props.row;
  const list = r.sections.length ? r.sections : [{ keys: [] as string[] }];
  return list.map(sec => ({
    owner: r.id,
    title: sec.title ? textOf(sec.title, locale.value) : t('cp.config'),
    defs: r.settings.filter(d => sec.keys.includes(d.key) && isVisible(d, draft) && !inSettings(r.id, d)),
  })).filter(sec => sec.defs.length);
});

// 这个组件注册的主窗口页面
const ownPages = computed(() => windows.pages.filter(p => p.owner === props.row.id));

// 提示条：组件进程崩溃的那条只给带代码的组件；无提示时不保留空白区域
const hostDown = computed(() => store.comps.host === 'crashed' && props.row.code);
const hasNotices = computed(() => {
  const r = props.row;
  return Boolean(r.error || r.dev || hostDown.value || r.requires?.length || picks.value.length || services.value.length || slots.value.length || r.features?.length || ownPages.value.length);
});
</script>

<template>
  <pane-view :title="`${nameOf(row)} [${row.id}]`" :actions="actions" :busy="!!saving">
    <div class="links">
      <span class="chip">{{ t('cp.currentVersion', { v: row.version }) }}</span>
      <button v-if="row.repository" type="button" class="chip link" @click="open(row.repository)">{{ t('cp.repository') }}</button>
      <button v-if="row.bugs" type="button" class="chip link" @click="open(row.bugs)">{{ t('cp.bugs') }}</button>
    </div>

    <div v-if="hasNotices" class="notices">
      <notice v-if="row.error" tone="error"><span :title="row.error">{{ t('cp.loadFailed') }}</span></notice>
      <notice v-if="hostDown" tone="warn">
        <span>{{ t('comp.hostCrashed') }}</span>
        <button type="button" class="link" @click="fox.compHostRestart()">{{ t('comp.hostRestart') }}</button>
      </notice>
      <template v-for="s in row.requires ?? []" :key="s.name">
        <notice :tone="s.on ? 'ok' : 'warn'">
          <span>{{ t('cp.requires') }}<button v-if="s.id" type="button" class="link" @click="openComponent(s.id)">{{ s.name }}</button><template v-else>{{ s.name }}</template> {{ s.on ? t('cp.loaded') : t('cp.notLoaded') }}</span>
        </notice>
      </template>
      <template v-for="p in picks" :key="`pick:${pickKey(p)}`">
        <notice v-if="p.id" :tone="loaded(p) ? 'ok' : 'warn'">
          <span>{{ t('cp.picked', { name: p.name }) }}<button type="button" class="link" @click="openComponent(p.id)">{{ chosenNameOfId(p.id) }}</button> {{ loaded(p) ? t('cp.loaded') : t('cp.notLoaded') }}</span>
        </notice>
        <notice v-else tone="warn">{{ t('cp.unpicked', { name: p.name }) }}</notice>
      </template>
      <notice v-for="x in pickedMissing" :key="`need:${x.of.id}:${x.service.name}`" tone="warn">
        <span>{{ t('cp.pickedRequires', { name: chosenName(x.of) }) }}<button v-if="x.service.id" type="button" class="link" @click="openComponent(x.service.id)">{{ x.service.name }}</button><template v-else>{{ x.service.name }}</template> {{ t('cp.notLoaded') }}</span>
      </notice>
      <notice v-for="x in missingSecrets" :key="`secret:${x.owner.id}:${x.def.key}`" tone="warn">
        <span>{{ t('cp.needSecret', { name: nameOf(x.owner), key: labelOf(x.def) }) }}</span>
        <button type="button" class="link" @click="openComponent(x.owner.id)">{{ t('cp.fill') }}</button>
      </notice>
      <template v-for="s in services" :key="s.name">
        <notice v-if="s.choose" :tone="s.tone">
          <span>{{ t(s.text, { name: s.name }) }}</span>
          <button type="button" class="link" @click="patch(s.choose)">{{ t('cp.select') }}</button>
        </notice>
        <notice v-else :tone="s.tone">{{ t(s.text, { name: s.name }) }}</notice>
      </template>
      <notice v-for="s in slots" :key="`slots:${s.panel ?? ''}`" :tone="s.panel === null ? 'warn' : 'info'">
        <span>{{ slotText(s) }}</span>
        <button type="button" class="link" @click="moveSlots(s)">{{ t('cp.slotMove') }}</button>
      </notice>
      <notice v-for="f in row.features ?? []" :key="f" tone="ok">{{ featureText(f) }}</notice>
      <notice v-for="p in ownPages" :key="p.id" tone="ok">
        <span>{{ t('cp.providesPage') }}<button type="button" class="link" @click="openPage(p.id)">{{ textOf(p.title, locale) }}</button></span>
      </notice>
      <notice v-if="row.dev" tone="info">
        <span>{{ t('cp.devFolder', { path: row.folder }) }}</span>
        <button type="button" class="link" @click="fox.compOpenFolder(row.folder)">{{ t('comp.openFolder') }}</button>
      </notice>
    </div>

    <component :is="x.component" v-for="x in addedBefore" :id="row.id" :key="x.key" />

    <detail-section v-for="sec in sections" :key="sec.title" :title="sec.title" legend="CONFIG">
      <config-row
        v-for="d in sec.defs" :key="`${row.id}:${d.key}`" :row="row" :def="d" :draft="draft" :secret="secretDraft[d.key]"
        :dirty="dirtyKeys.includes(d.key)" @set="(v: unknown) => setDraft(sec.owner, d.key, v)"
      />
    </detail-section>

    <detail-section v-for="{ row: r, defs } in chosenParts" :key="`chosen:${r.id}`" :title="chosenName(r)" legend="CONFIG">
      <config-row
        v-for="d in defs" :key="`${r.id}:${d.key}`" :row="r" :def="d" :draft="chosenDraft(r)"
        :dirty="chosenDirty(r).includes(d.key)" @set="(v: unknown) => setChosen(r, d.key, v)"
      />
      <detail-row :title="t('cp.allSettings')" inset>
        <n-button @click="openComponent(r.id)">{{ t('cp.open') }}</n-button>
      </detail-row>
    </detail-section>

    <component :is="x.component" v-for="x in addedAfter" :id="row.id" :key="x.key" />

    <detail-section v-if="pack && isMain" :title="t('cp.pack.title')" legend="PACK" tight>
      <template #body>
        <pack-facts :pack="pack" />
        <h3 class="sub">{{ t('cp.pack.children') }} <span class="meta">{{ packChildren.length }}</span></h3>
        <div class="list">
          <member-row v-for="r in packChildren" :key="r.id" :row="r" />
        </div>
      </template>
    </detail-section>

    <template #dialogs>
      <n-modal :show="pendingLeave !== null" :close-on-esc="!saving" :mask-closable="!saving" @update:show="(v: boolean) => !v && finishLeave(false)">
        <div class="leave-dialog" role="dialog" aria-modal="true" aria-labelledby="component-leave-title" aria-describedby="component-leave-description">
          <h2 id="component-leave-title">{{ t('cp.leaveTitle') }}</h2>
          <p id="component-leave-description">{{ t('cp.leaveBody', { name: nameOf(row) }) }}</p>
          <footer>
            <n-button quaternary :disabled="!!saving" @click="finishLeave(false)">{{ t('cp.stay') }}</n-button>
            <n-button type="error" secondary :disabled="!!saving" @click="finishLeave(true)">{{ t('cp.discard') }}</n-button>
            <n-button type="primary" :loading="!!saving" :disabled="!!saving" @click="saveAndLeave">{{ t('cp.saveAndLeave') }}</n-button>
          </footer>
        </div>
      </n-modal>
      <ask-dialog v-model:show="renaming" :title="t('cp.rename')" :body="t('cp.renameDesc')" :input="store.settings.components.names[row.id] ?? ''" :ok="t('cp.apply')" @ok="rename" />
      <pack-remove v-if="pack" v-model:show="removing" :pack="pack" @ok="remove" />
      <ask-dialog
        v-else v-model:show="removing" :title="row.dev ? t('comp.removeDevOk', { name: nameOf(row) }) : t('comp.uninstallOk', { name: nameOf(row) })"
        :body="row.dev ? t('comp.removeDevConfirm', { name: nameOf(row) }) : t('comp.uninstallConfirm', { name: nameOf(row) })"
        :ok="row.dev ? t('comp.removeDev') : t('comp.uninstall')" danger @ok="remove"
      />
    </template>
  </pane-view>
</template>

<style scoped>
.links {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.chip {
  height: 32px;
  display: inline-flex;
  align-items: center;
  padding: 0 12px;
  border: 1px solid var(--control-border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 13px;
}
.chip.link {
  cursor: pointer;
}
.chip.link:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.notices {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
/* 提示行尾的按钮不随说明文字换行 */
.notice > .link {
  flex: none;
}
.sub {
  margin: 16px 0 8px;
  font-size: 15px;
  font-weight: 700;
}
.sub .meta {
  font-weight: 400;
}
.list {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
}
.leave-dialog {
  width: min(440px, calc(100% - 32px));
  padding: 20px 24px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 12px 32px rgba(17, 24, 39, 0.18);
}
.leave-dialog h2 {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
}
.leave-dialog p {
  margin: 0 0 16px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.leave-dialog footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
</style>
