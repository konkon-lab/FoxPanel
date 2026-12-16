// 组合包在主窗口各页共用的规则：领头的组件、组件属于哪个包、组件页里包那一层的 key，和组件显示的名字。
// 名字三种：自己的名字；「选用了哪个组件」的地方显示的名字(子组件显示主组件的)；脱离层级平铺列出时的名字(子组件前面带主组件的)。

import { locale, store, textOf } from '@konkon-lab/foxpanel-window';
import type { ComponentRow, Locale, PackInfo } from '@konkon-lab/foxpanel-sdk';

// 组件页里组合包那一层的 key(nav.group 用它)
export const packKey = (name: string): string => `p:${name}`;

// 领头的组件 id：主组件，没有主组件时是第一个成员；包里一个组件都没有时为 undefined
export const packLead = (p: PackInfo): string | undefined => p.main ?? p.ids[0];

// 组件属于的组合包；不属于组合包时为 undefined
export function packOf(row: Pick<ComponentRow, 'pack'>, packs: readonly PackInfo[]): PackInfo | undefined {
  return row.pack === undefined ? undefined : packs.find(p => p.name === row.pack);
}

// 确定名称所依据的数据：组件列表、组合包、重命名表和界面语言
export interface NameSource {
  rows: readonly ComponentRow[];
  packs: readonly PackInfo[];
  names: Readonly<Record<string, string>>;
  locale: Locale;
}

// 组件自己的名字：重命名过的优先
export const ownNameIn = (row: ComponentRow, src: NameSource): string => src.names[row.id] || textOf(row.name, src.locale);

// 子组件的主组件那一行：row 属于有主组件的组合包、自己不是主组件、主组件装着；否则为 undefined
export function mainOf(row: ComponentRow, src: NameSource): ComponentRow | undefined {
  const main = packOf(row, src.packs)?.main ?? null;
  return main === null || main === row.id ? undefined : src.rows.find(r => r.id === main);
}

// 「选用了哪个组件」的地方显示的名字：子组件显示主组件的名字，别的组件显示自己的
export function chosenNameIn(row: ComponentRow, src: NameSource): string {
  return ownNameIn(mainOf(row, src) ?? row, src);
}

// 平铺列出组件的地方显示的名字：子组件是「主组件的名字 · 自己的名字」，别的组件是自己的名字
export function listedNameIn(row: ComponentRow, src: NameSource): string {
  const main = mainOf(row, src);
  return main ? `${ownNameIn(main, src)} · ${ownNameIn(row, src)}` : ownNameIn(row, src);
}

// 主窗口当前的组件列表、重命名表和界面语言
const current = (): NameSource => ({ rows: store.comps.rows, packs: store.comps.packs, names: store.settings.components.names, locale: locale.value });

export const ownName = (row: ComponentRow): string => ownNameIn(row, current());
export const chosenName = (row: ComponentRow): string => chosenNameIn(row, current());
export const listedName = (row: ComponentRow): string => listedNameIn(row, current());

// 一个组件 id 平铺列出时的名字；组件列表里没有这个组件时显示 id
export function listedNameOfId(id: string): string {
  const row = store.comps.rows.find(r => r.id === id);
  return row ? listedName(row) : id;
}
