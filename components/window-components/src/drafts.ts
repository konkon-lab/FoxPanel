// 组件详情中的设置草稿，不含界面：正在查看的组件一份，选用的组件(清单 provider 设置项选中的组件)各一份，
// 同步、判断改动、生成提交均为同一套(useDrafts 持有)；以及保存设置时要做的各步(saveSteps)。

import { computed, reactive, watch, type ComputedRef } from 'vue';
import type { ComponentPatch, ComponentRow } from '@konkon-lab/foxpanel-sdk';
import { chosenRows } from './chosen.ts';
import { clone, same } from './values.ts';

// 一个组件的草稿：draft 为编辑中的值，saved 为上次同步草稿时的已保存值
export interface SettingsDraft {
  draft: Record<string, unknown>;
  saved: Record<string, unknown>;
}
// 组件 id → 它的草稿
export type Drafts = Record<string, SettingsDraft>;

// 提交一个组件改了的几项设置
export type ConfigsPatch = Extract<ComponentPatch, { kind: 'configs' }>;

// 保存设置时要做的一步：存一个 secret(空字符串 = 清除)，或提交一个组件改了的设置
export type SaveStep = { kind: 'secret'; id: string; key: string; value: string } | ConfigsPatch;

// 同步草稿：为 wanted 中无草稿的组件创建草稿；已有草稿的组件的设置在其他位置修改时，草稿中未编辑的项同步更新，
// 清单里已不存在的项予以移除；不在 rows 中(已卸载)的组件的草稿予以清除
export function syncDrafts(drafts: Drafts, wanted: readonly ComponentRow[], rows: readonly ComponentRow[]): void {
  for (const r of wanted) drafts[r.id] ??= { draft: clone(r.config), saved: clone(r.config) };
  for (const [id, had] of Object.entries(drafts)) {
    const r = rows.find(x => x.id === id);
    if (!r) {
      delete drafts[id];
      continue;
    }
    for (const k of Object.keys(had.draft)) if (!(k in r.config)) delete had.draft[k];
    for (const [k, v] of Object.entries(r.config)) if (same(had.draft[k], had.saved[k])) had.draft[k] = clone(v);
    had.saved = clone(r.config);
  }
}

// 一个组件的草稿里改了的键(和它保存着的设置比)；它没有草稿时是空的
export function dirtyKeys(drafts: Readonly<Drafts>, row: ComponentRow): string[] {
  const had = drafts[row.id];
  return had ? Object.keys(had.draft).filter(k => !same(had.draft[k], row.config[k])) : [];
}

// 有改动的草稿各生成一条设置改动，按创建草稿的顺序；每个组件仅一条
export function draftPatches(drafts: Readonly<Drafts>, rows: readonly ComponentRow[]): ConfigsPatch[] {
  return Object.entries(drafts).flatMap(([id, had]) => {
    const r = rows.find(x => x.id === id);
    const keys = r ? dirtyKeys(drafts, r) : [];
    return keys.length ? [{ kind: 'configs' as const, id, values: Object.fromEntries(keys.map(k => [k, had.draft[k]])) }] : [];
  });
}

// 组件详情持有的各份草稿
export interface SettingsDrafts {
  chosen: ComputedRef<ComponentRow[]>;     // 正在查看的组件的草稿里选用的组件，详情里各一节
  changes: ComputedRef<ConfigsPatch[]>;    // 要提交的改动(draftPatches)：正在查看的组件在最前，其后含下拉中已取消选择的组件的
  valuesOf(r: ComponentRow): Record<string, unknown>;   // 组件设置各行显示的值：其草稿，无草稿时为已保存的设置
  dirtyOf(r: ComponentRow): string[];      // 一个组件的草稿里改了的键
  set(r: ComponentRow, key: string, v: unknown): void;   // 修改组件草稿中的一项；无草稿时忽略
  reset(): void;                           // 清空全部草稿，按已保存的设置重新生成
}

// 持有详情里的各份草稿：owner 是正在查看的组件，all 是组件列表(两个都是响应式的)。
// 选用的组件变化、有草稿的组件设置在其他位置修改或组件卸载时，同步草稿(syncDrafts)
export function useDrafts(owner: () => ComponentRow, all: () => readonly ComponentRow[]): SettingsDrafts {
  const drafts = reactive<Drafts>({});
  const valuesOf = (r: ComponentRow): Record<string, unknown> => drafts[r.id]?.draft ?? r.config;
  const chosen = computed(() => chosenRows(owner(), valuesOf(owner()), all()));
  // 选用了哪些组件取决于正在查看的组件的草稿，因此它的草稿先同步
  function sync(): void {
    syncDrafts(drafts, [owner()], all());
    syncDrafts(drafts, chosen.value, all());
  }
  watch(
    () => [chosen.value.map(r => r.id), Object.keys(drafts).map(id => all().find(r => r.id === id)?.config)],
    sync,
    { immediate: true, deep: true },
  );
  return {
    chosen,
    changes: computed(() => draftPatches(drafts, all())),
    valuesOf,
    dirtyOf: r => dirtyKeys(drafts, r),
    set(r, key, v) {
      const had = drafts[r.id];
      if (had) had.draft[key] = v;
    },
    reset() {
      for (const id of Object.keys(drafts)) delete drafts[id];
      sync();
    },
  };
}

// 保存设置的步骤依次为：逐个保存组件 id 的 secret(去除首尾空白)，再逐条提交各组件的改动 changes
export function saveSteps(id: string, secrets: Readonly<Record<string, string>>, changes: readonly ConfigsPatch[]): SaveStep[] {
  return [
    ...Object.entries(secrets).map(([key, value]) => ({ kind: 'secret' as const, id, key, value: value.trim() })),
    ...changes,
  ];
}
