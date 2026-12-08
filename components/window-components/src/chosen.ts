// 组件详情里选用的组件(清单的 provider 设置项选中的那些)，不带界面：草稿里选中了哪些、哪些有自己的一节(chosenSections)、
// 它们各自设置的草稿(useChosen 持有)、保存着的选用关系里不重复的各条和它们都就绪没有(picksReady)、保存设置时要做的各步；
// 以及组件自己提供的各服务的提示(serviceNotices)。

import { computed, reactive, watch, type ComputedRef } from 'vue';
import type { ComponentPatch, ComponentRow, SettingDef } from '@konkon-lab/foxpanel-sdk';
import { clone, same } from './values.ts';

// 一个选用的组件的草稿：draft 是改着的值，saved 是上一次对草稿时它保存着的值
export interface ChosenDraft {
  draft: Record<string, unknown>;
  saved: Record<string, unknown>;
}
// 组件 id → 它的草稿
export type ChosenDrafts = Record<string, ChosenDraft>;

// 提交一个组件改了的几项设置
export type ConfigsPatch = Extract<ComponentPatch, { kind: 'configs' }>;

// 保存设置时要做的一步：存一个 secret(空字符串 = 清除)，或提交一个组件改了的设置
export type SaveStep = { kind: 'secret'; id: string; key: string; value: string } | ConfigsPatch;

// owner 的草稿里各 provider 设置项选中的组件，按设置项的顺序：装着(在 rows 里)、提供那个服务、不是 owner 自己；
// 几个设置项选了同一个组件时只出一次
export function chosenRows(owner: ComponentRow, draft: Readonly<Record<string, unknown>>, rows: readonly ComponentRow[]): ComponentRow[] {
  const out = new Map<string, ComponentRow>();
  for (const d of owner.settings) {
    if (d.type !== 'provider') continue;
    const id = draft[d.key];
    const r = typeof id === 'string' && id !== owner.id ? rows.find(x => x.id === id) : undefined;
    if (r?.provides?.includes(d.service)) out.set(r.id, r);
  }
  return [...out.values()];
}

// 详情里一个选用的组件的那一节：row 是那个组件，defs 是这一节里列的设置项
export interface ChosenSection {
  row: ComponentRow;
  defs: SettingDef[];
}

// 选用的组件各自的那一节，按 rows 的顺序：列密钥以外、listed 说要列的设置项；一项都不列的组件没有这一节
export function chosenSections(rows: readonly ComponentRow[], listed: (row: ComponentRow, def: SettingDef) => boolean): ChosenSection[] {
  return rows
    .map(row => ({ row, defs: row.settings.filter(d => d.type !== 'secret' && listed(row, d)) }))
    .filter(sec => sec.defs.length > 0);
}

// 对一遍草稿：chosen(选中着的组件)里没有草稿的取一份；有草稿的组件(下拉换走了的也留着)的设置在别处改了时，
// 草稿里没改过的项跟着变；组件不在 rows 里(卸载了)的草稿不留
export function syncChosen(drafts: ChosenDrafts, chosen: readonly ComponentRow[], rows: readonly ComponentRow[]): void {
  for (const r of chosen) drafts[r.id] ??= { draft: clone(r.config), saved: clone(r.config) };
  for (const [id, had] of Object.entries(drafts)) {
    const r = rows.find(x => x.id === id);
    if (!r) {
      delete drafts[id];
      continue;
    }
    for (const [k, v] of Object.entries(r.config)) if (same(had.draft[k], had.saved[k])) had.draft[k] = clone(v);
    had.saved = clone(r.config);
  }
}

// 一个组件的草稿里改了的键(和它保存着的设置比)；它没有草稿时是空的
export function chosenDirty(drafts: Readonly<ChosenDrafts>, row: ComponentRow): string[] {
  const had = drafts[row.id];
  return had ? Object.keys(had.draft).filter(k => !same(had.draft[k], row.config[k])) : [];
}

// 有改动的草稿各一条设置改动，按取草稿的先后；下拉换走了的组件的改动也在里面，一个组件只有一条
export function chosenPatches(drafts: Readonly<ChosenDrafts>, rows: readonly ComponentRow[]): ConfigsPatch[] {
  return Object.entries(drafts).flatMap(([id, had]) => {
    const r = rows.find(x => x.id === id);
    const keys = r ? chosenDirty(drafts, r) : [];
    return keys.length ? [{ kind: 'configs' as const, id, values: Object.fromEntries(keys.map(k => [k, had.draft[k]])) }] : [];
  });
}

// 一个组件详情里选用的组件这一块
export interface Chosen {
  rows: ComputedRef<ComponentRow[]>;       // 选中着的组件，详情里各一节
  changes: ComputedRef<ConfigsPatch[]>;    // 各草稿里要提交的改动(chosenPatches)
  valuesOf(r: ComponentRow): Record<string, unknown>;   // 一个组件那一节显示的值：它的草稿，没有草稿时是保存着的设置
  dirtyOf(r: ComponentRow): string[];      // 一个组件的草稿里改了的键
  set(r: ComponentRow, key: string, v: unknown): void;   // 改一个组件草稿里的一项；它没有草稿时不收
  reset(): void;                           // 草稿全部丢掉，按选中着的组件重新取
}

// 持有选用的组件的草稿：owner 是正在显示的组件，draft 是它的草稿，all 是组件列表(三个都是响应式的)。
// 选中的组件变了，或有草稿的组件的设置在别处改了、组件卸载了时，对一遍草稿(syncChosen)
export function useChosen(owner: () => ComponentRow, draft: Readonly<Record<string, unknown>>, all: () => readonly ComponentRow[]): Chosen {
  const drafts = reactive<ChosenDrafts>({});
  const rows = computed(() => chosenRows(owner(), draft, all()));
  watch(
    () => [rows.value.map(r => r.id), Object.keys(drafts).map(id => all().find(r => r.id === id)?.config)],
    () => syncChosen(drafts, rows.value, all()),
    { immediate: true, deep: true },
  );
  return {
    rows,
    changes: computed(() => chosenPatches(drafts, all())),
    valuesOf: r => drafts[r.id]?.draft ?? r.config,
    dirtyOf: r => chosenDirty(drafts, r),
    set(r, key, v) {
      const had = drafts[r.id];
      if (had) had.draft[key] = v;
    },
    reset() {
      for (const id of Object.keys(drafts)) delete drafts[id];
      syncChosen(drafts, rows.value, all());
    },
  };
}

// 保存设置的各步，按顺序：组件 id 的 secret 逐个(去掉两头的空白)，它改了的设置 values 一次(没有改动时没有这一步)，
// 再是选用的组件各自的改动 chosen
export function saveSteps(id: string, secrets: Readonly<Record<string, string>>, values: Record<string, unknown>, chosen: readonly ConfigsPatch[]): SaveStep[] {
  return [
    ...Object.entries(secrets).map(([key, value]) => ({ kind: 'secret' as const, id, key, value: value.trim() })),
    ...(Object.keys(values).length ? [{ kind: 'configs' as const, id, values }] : []),
    ...chosen,
  ];
}

// 保存着的选用关系里一条的标识：服务名和选中的组件
export const pickKey = (p: { name: string; id: string | null }): string => `${p.name}:${p.id ?? ''}`;

// 保存着的选用关系里服务名和选中的组件都一样的只留一条
export function distinctPicks<T extends { name: string; id: string | null }>(picks: readonly T[]): T[] {
  const seen = new Set<string>();
  return picks.filter(p => {
    const key = pickKey(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// 一条选用关系选中的组件加载着：选了组件、它在用、它的主进程部分没有加载出错(rows = 组件列表)
export function pickLoaded(p: { id: string | null; on: boolean }, rows: readonly ComponentRow[]): boolean {
  return p.id !== null && p.on && !rows.find(r => r.id === p.id)?.error;
}

// 保存着的选用关系都就绪：每一条选中的组件都加载着；一条都没有时算就绪
export function picksReady(picks: readonly { id: string | null; on: boolean }[], rows: readonly ComponentRow[]): boolean {
  return picks.every(p => pickLoaded(p, rows));
}

// 选用一个服务的提供者的改动
export type ChoosePatch = Extract<ComponentPatch, { kind: 'choose' }>;

// 清单 provides 里一个服务名的提示：文案和色调；choose 是提示行尾「选用」按钮发的改动，没有时不带按钮
export interface ServiceNotice {
  name: string;
  text: 'cp.willProvide' | 'cp.standby' | 'cp.providesService' | 'cp.notChosen' | 'cp.noneChosen';
  tone: 'ok' | 'info' | 'warn';
  choose?: ChoosePatch;
}

// 一个组件清单 provides 里各服务名的提示：组件没在用是「启用后将会提供」；在用而生效的不是它时，
// 是「当前选用的不是此组件」(rows(组件列表)里别的组件也都没生效时用警告的色调，还有别的在用的提供者时写「尚未选用」)，带选用它的改动；
// 登记了但同名的提供者里排在前面的那个在提供是「待命」，别的是「提供了」。
// ready = 它保存着的选用关系都就绪；没有都就绪时(各有自己的提示)「提供了」的那条不出
export function serviceNotices(row: Pick<ComponentRow, 'id' | 'active' | 'provides' | 'standby' | 'serves'>, ready: boolean, rows: readonly ComponentRow[]): ServiceNotice[] {
  return (row.provides ?? []).flatMap((name): ServiceNotice[] => {
    if (!row.active) return [{ name, text: 'cp.willProvide', tone: 'info' }];
    const own = row.serves?.find(s => s.name === name);
    if (own && !own.serving) {
      // 没有别的在用的提供者而它没生效：选用记录里是一个没在用的组件
      const choose: ChoosePatch = { kind: 'choose', service: name, id: row.id };
      const served = rows.some(r => r.id !== row.id && r.serves?.some(s => s.name === name && s.serving));
      if (served) return [{ name, text: 'cp.notChosen', tone: 'info', choose }];
      return [{ name, text: own.rivals > 0 ? 'cp.noneChosen' : 'cp.notChosen', tone: 'warn', choose }];
    }
    if (row.standby?.includes(name)) return [{ name, text: 'cp.standby', tone: 'info' }];
    return ready ? [{ name, text: 'cp.providesService', tone: 'ok' }] : [];
  });
}

// 保存着的选用关系里选中的组件各一行，按选用关系的顺序；不在 rows 里的不算，几条选了同一个组件时只出一次
export function pickedRows(picks: readonly { id: string | null }[], rows: readonly ComponentRow[]): ComponentRow[] {
  const out = new Map<string, ComponentRow>();
  for (const p of picks) {
    const r = rows.find(x => x.id === p.id);
    if (r) out.set(r.id, r);
  }
  return [...out.values()];
}
