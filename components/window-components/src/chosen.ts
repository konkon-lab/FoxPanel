// 组件详情中选用的组件(清单 provider 设置项选中的组件)，不含界面：草稿里选中了哪些、哪些有自己的一节(chosenSections)、
// 它们各自设置的草稿(useChosen 持有)、保存着的选用关系里不重复的各条和它们都就绪没有(picksReady)、保存设置时要做的各步；
// 以及组件自己提供的各服务的提示(serviceNotices)、未显示于本面板的部件的提示(slotNotices)。

import { computed, reactive, watch, type ComputedRef } from 'vue';
import type { ComponentPatch, ComponentRow, SettingDef } from '@konkon-lab/foxpanel-sdk';
import { clone, same } from './values.ts';

// 选用组件的草稿：draft 为编辑中的值，saved 为上次同步草稿时的已保存值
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
// 多个设置项选中同一组件时仅列出一次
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

// 详情中选用组件对应的设置节：row 为该组件，defs 为该节列出的设置项
export interface ChosenSection {
  row: ComponentRow;
  defs: SettingDef[];
}

// 各选用组件的设置节，按 rows 顺序：列出密钥以外、由 listed 判定需列出的设置项；无可列项的组件不生成该节
export function chosenSections(rows: readonly ComponentRow[], listed: (row: ComponentRow, def: SettingDef) => boolean): ChosenSection[] {
  return rows
    .map(row => ({ row, defs: row.settings.filter(d => d.type !== 'secret' && listed(row, d)) }))
    .filter(sec => sec.defs.length > 0);
}

// 同步草稿：为 chosen(当前选中的组件)中无草稿的组件创建草稿；已有草稿的组件(含下拉中已取消选择的)的设置在其他位置修改时，
// 草稿中未编辑的项同步更新；不在 rows 中(已卸载)的组件的草稿予以清除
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

// 有改动的草稿各生成一条设置改动，按创建草稿的顺序；包含下拉中已取消选择的组件的改动，每个组件仅一条
export function chosenPatches(drafts: Readonly<ChosenDrafts>, rows: readonly ComponentRow[]): ConfigsPatch[] {
  return Object.entries(drafts).flatMap(([id, had]) => {
    const r = rows.find(x => x.id === id);
    const keys = r ? chosenDirty(drafts, r) : [];
    return keys.length ? [{ kind: 'configs' as const, id, values: Object.fromEntries(keys.map(k => [k, had.draft[k]])) }] : [];
  });
}

// 组件详情中的选用组件部分
export interface Chosen {
  rows: ComputedRef<ComponentRow[]>;       // 选中着的组件，详情里各一节
  changes: ComputedRef<ConfigsPatch[]>;    // 各草稿里要提交的改动(chosenPatches)
  valuesOf(r: ComponentRow): Record<string, unknown>;   // 组件设置节显示的值：其草稿，无草稿时为已保存的设置
  dirtyOf(r: ComponentRow): string[];      // 一个组件的草稿里改了的键
  set(r: ComponentRow, key: string, v: unknown): void;   // 修改组件草稿中的一项；无草稿时忽略
  reset(): void;                           // 清空全部草稿，并按当前选中的组件重新生成
}

// 持有选用的组件的草稿：owner 是正在显示的组件，draft 是它的草稿，all 是组件列表(三个都是响应式的)。
// 选中的组件变化、有草稿的组件设置在其他位置修改或组件卸载时，同步草稿(syncChosen)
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

// 保存设置的步骤依次为：逐个保存组件 id 的 secret(去除首尾空白)，一次提交其修改的设置 values(无改动时省略)，
// 最后提交各选用组件的改动 chosen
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
  text: 'cp.willProvide' | 'cp.providesService' | 'cp.notChosen' | 'cp.noneChosen';
  tone: 'ok' | 'info' | 'warn';
  choose?: ChoosePatch;
}

// 一个组件清单 provides 里各服务名的提示：组件没在用是「启用后将会提供」；在用而生效的不是它时，
// 是「当前选用的不是此组件」(rows(组件列表)里别的组件也都没生效时用警告的色调，还有别的在用的提供者时写「尚未选用」)，带选用它的改动；
// 生效时为「提供了」。ready 表示其保存的选用关系均已就绪；未全部就绪时(各有专门提示)不显示「提供了」提示
export function serviceNotices(row: Pick<ComponentRow, 'id' | 'active' | 'provides' | 'serves'>, ready: boolean, rows: readonly ComponentRow[]): ServiceNotice[] {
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
    return ready ? [{ name, text: 'cp.providesService', tone: 'ok' }] : [];
  });
}

// 面板组件的一个插槽
type SlotRow = NonNullable<ComponentRow['slots']>[number];

// 未显示于本面板的部件的提示，按部件所在的面板各一条：slots 为这些部件的插槽；panel 为当前显示它们的面板的组件 id，
// 未显示于任何面板时为 null；choose 为将它们移至本面板的各项改动
export interface SlotNotice {
  slots: SlotRow[];
  panel: string | null;
  choose: ChoosePatch[];
}

// 一个面板组件的插槽提示：它在用、而插槽不归它时才有；没有在用部件的插槽不列出，改动中仍包含，
// 整条提示的插槽均没有部件时不提示。rows 为组件列表
export function slotNotices(row: Pick<ComponentRow, 'id' | 'active' | 'slots'>, rows: readonly ComponentRow[]): SlotNotice[] {
  if (!row.active) return [];
  const away = new Map<string | null, SlotRow[]>();
  for (const slot of row.slots ?? []) if (slot.owner !== row.id) away.set(slot.owner, [...away.get(slot.owner) ?? [], slot]);
  return [...away].flatMap(([panel, all]) => {
    const slots = all.filter(slot => rows.some(r => r.active && r.form === 'part' && r.of === slot.name));
    return slots.length ? [{ slots, panel, choose: all.map(slot => ({ kind: 'choose' as const, service: slot.key, id: row.id })) }] : [];
  });
}

// 保存的选用关系中选中的组件各占一行，按选用关系顺序；不在 rows 中的不计入，多条选中同一组件时仅列出一次
export function pickedRows(picks: readonly { id: string | null }[], rows: readonly ComponentRow[]): ComponentRow[] {
  const out = new Map<string, ComponentRow>();
  for (const p of picks) {
    const r = rows.find(x => x.id === p.id);
    if (r) out.set(r.id, r);
  }
  return [...out.values()];
}
