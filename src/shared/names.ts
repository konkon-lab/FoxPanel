// 组合包里组件显示的名字(纯函数)：自己的名字；「选用了哪个组件」的地方显示的名字(子组件显示主组件的)；脱离层级平铺列出时的名字(子组件前面带主组件的)。
// 宿主的选用组件下拉(src/renderer/controls/fields.ts)和预装组件共用的 components/_shared/window/packs.ts 都用这一份。

import { textOf } from './manifest.ts';
import type { Locale } from './public/base.ts';
import type { ComponentRow, PackInfo } from './public/components.ts';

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
  const main = row.pack === undefined ? null : src.packs.find(p => p.name === row.pack)?.main ?? null;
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
