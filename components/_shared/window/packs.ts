// 组合包在主窗口各页共用的规则：组件属于哪个包、组件页里包那一层的 key，和按主窗口当前的数据取组件显示的名字。
// 名字的规则在核心的 src/shared/names.ts(宿主的选用组件下拉也用它)。

import { locale, store } from '@konkon-lab/foxpanel-window';
import type { ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { chosenNameIn, listedNameIn, ownNameIn, type NameSource } from '../../../src/shared/names.ts';

// 组件页里组合包那一层的 key，也是组件页选中组合包时的位置
export const packKey = (name: string): string => `p:${name}`;

// 组件属于的组合包；不属于组合包时为 undefined
export function packOf(row: Pick<ComponentRow, 'pack'>, packs: readonly PackInfo[]): PackInfo | undefined {
  return row.pack === undefined ? undefined : packs.find(p => p.name === row.pack);
}

// 主窗口当前的组件列表、重命名表和界面语言
const current = (): NameSource => ({ rows: store.comps.rows, packs: store.comps.packs, names: store.settings.components.names, locale: locale.value });

// 组件自己的名字、「选用了哪个组件」的地方显示的名字、平铺列出时的名字
export const ownName = (row: ComponentRow): string => ownNameIn(row, current());
export const chosenName = (row: ComponentRow): string => chosenNameIn(row, current());
export const listedName = (row: ComponentRow): string => listedNameIn(row, current());

// 按组件 id 取名字，组件列表里没有这个组件时显示 id：被选用的地方、平铺列出时
const nameOfId = (id: string, name: (row: ComponentRow) => string): string => {
  const row = store.comps.rows.find(r => r.id === id);
  return row ? name(row) : id;
};
export const chosenNameOfId = (id: string): string => nameOfId(id, chosenName);
export const listedNameOfId = (id: string): string => nameOfId(id, listedName);
