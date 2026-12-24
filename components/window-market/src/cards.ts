// 市场页卡片的数据(纯函数)：每个包生成一张卡片(显示名、简介、类别、成员表、状态、「打开」的目标)，
// 左栏类别的计数和筛选，安装确认框里的成员表、带程序的个数、和已装组件重复的组件。

import { textOf } from '@konkon-lab/foxpanel-window';
import type { ComponentForm, ComponentRow, Locale, MarketContent, MarketItem, MarketPack, MarketSummary, PackInfo, UnusableInstalled } from '@konkon-lab/foxpanel-sdk';
import { formNameIn } from '../../_shared/window/i18n.ts';
import { packKey } from '../../_shared/window/packs.ts';
import { BROKEN_KEY, canUpdate } from '../../_shared/window/unusable.ts';

// 状态：未从 npm 安装过该包视为未安装(本地安装的同 id 组件将被 npm 安装的替换)；装着而不能使用的包也算已安装
export type State = 'notInstalled' | 'installed' | 'updatable';
export const STATES: readonly State[] = ['notInstalled', 'installed', 'updatable'];

// 左栏的类别：组件的各种形式，和「组合包」
export type Category = ComponentForm | 'pack';

export const MEMBERS_SHOWN = 5;   // 卡片的成员表最多几行；成员更多时最后一行写「另有 N 个」

// 组合包里的一个组件
export interface Member {
  id: string;
  name: string;
  category: string;   // 形式的名字
  code: boolean;      // 带程序
  main: boolean;      // 主组件
}

// 「打开」的目标：组件详情，或组件页里的一段(group 为其 key：组合包页，不能使用的包所在的「加载失败」)
export type Target = { component: string } | { group: string };

// 卡片上按包的种类不同的部分：单组件包是类别名(已装的同类组件起了名字时用那个名字)；
// 组合包是全部成员 members、卡片上列出的 listed 和没列出的个数 more
export type CardBody =
  | { kind: 'component'; category: string }
  | { kind: 'pack'; members: Member[]; listed: Member[]; more: number };

// 一张卡片：市场里的包和按它算好的显示内容
export interface Card {
  item: MarketItem;
  body: CardBody;
  name: string;                          // 显示名：组合包是包名
  desc: string;                          // 简介：清单里的，没有时用 npm 包的
  forms: ComponentForm[];                // 包里各组件的形式，不重复
  dataOnly: boolean;                     // 纯数据：包里的组件都不带程序
  installed: string | null;              // 从 npm 装的这个包的版本；未安装、版本无法读取时为 null
  open: Target | null;                   // 未安装时为 null
  state: State;
}

// 生成卡片所需的数据：组件列表、已安装的组合包、不能使用的包和界面语言
export interface CardSource {
  rows: readonly ComponentRow[];
  packs: readonly PackInfo[];
  unusable: readonly UnusableInstalled[];
  locale: Locale;
}

// 组合包的成员表
export function membersOf(pack: MarketPack, src: CardSource): Member[] {
  return pack.components.map(c => ({
    id: c.id, name: textOf(c.name, src.locale), category: formNameIn(c, src.rows), code: c.code, main: c.id === pack.main,
  }));
}

// 卡片上列出的成员：不超过 MEMBERS_SHOWN 个时全列，更多时列前 MEMBERS_SHOWN - 1 个
export function listedMembers(members: readonly Member[]): { listed: Member[]; more: number } {
  const listed = members.length > MEMBERS_SHOWN ? members.slice(0, MEMBERS_SHOWN - 1) : [...members];
  return { listed, more: members.length - listed.length };
}

// 从 npm 装的包 item 的状态、已装的版本和「打开」的目标：不能使用的包打开「加载失败」，其余(含未安装的)打开 local。
// 列出的版本适用于当前程序，且能从已装的版本更新到它时才算可更新(见 canUpdate)
function installedOf(item: MarketItem, src: CardSource, local: Target | null): Pick<Card, 'installed' | 'open' | 'state'> {
  const broken = src.unusable.find(u => u.npm === item.name);
  const from = broken ?? src.rows.find(r => r.npm === item.name);
  if (!from) return { installed: null, open: local, state: 'notInstalled' };
  const updatable = item.reason === null && canUpdate(from.version, broken !== undefined, item.version);
  return { installed: from.version, open: broken ? { group: BROKEN_KEY } : local, state: updatable ? 'updatable' : 'installed' };
}
const distinct = <T>(list: readonly T[]): T[] => [...new Set(list)];

function packCard(item: MarketItem, pack: MarketPack, src: CardSource): Card {
  const members = membersOf(pack, src);
  const ids = members.map(m => m.id);
  const rows = src.rows.filter(r => ids.includes(r.id));
  const info = src.packs.find(p => p.name === item.name);
  const lead = info ? info.main : (rows.find(r => r.id === pack.main) ?? rows[0])?.id ?? null;
  return {
    item, body: { kind: 'pack', members, ...listedMembers(members) },
    ...installedOf(item, src, lead !== null ? { component: lead } : info ? { group: packKey(info.name) } : null),
    name: textOf(pack.name, src.locale),
    desc: pack.description ? textOf(pack.description, src.locale) : item.description,
    forms: distinct(pack.components.map(c => c.form)),
    dataOnly: pack.components.every(c => !c.code),
  };
}

function singleCard(item: MarketItem, c: MarketSummary, src: CardSource): Card {
  return {
    item, body: { kind: 'component', category: formNameIn(c, src.rows) },
    ...installedOf(item, src, src.rows.some(r => r.id === c.id) ? { component: c.id } : null),
    name: textOf(c.name, src.locale),
    desc: c.description ? textOf(c.description, src.locale) : item.description,
    forms: [c.form],
    dataOnly: !c.code,
  };
}

export function cardOf(item: MarketItem, src: CardSource): Card {
  const { content } = item;
  return content.kind === 'pack' ? packCard(item, content.pack, src) : singleCard(item, content.component, src);
}

// 搜索：显示名、包名、发布者、简介、成员的名字里有这段字(不分大小写)；q 已经是小写
export function found(c: Card, q: string): boolean {
  const members = c.body.kind === 'pack' ? c.body.members.map(m => m.name) : [];
  return [c.name, c.item.name, c.item.publisher, c.desc, ...members].some(s => s.toLowerCase().includes(q));
}

// 一张卡片算进哪些类别：包里各组件的形式；组合包还算「组合包」
export const categoriesOf = (c: Card): Category[] => (c.body.kind === 'pack' ? [...c.forms, 'pack'] : c.forms);

// 左栏各类别的数量：形式按出现的先后，「组合包」在最后
export function categoryCounts(cards: readonly Card[]): { key: Category; count: number }[] {
  const n = new Map<Category, number>();
  for (const c of cards) for (const k of categoriesOf(c)) n.set(k, (n.get(k) ?? 0) + 1);
  const packs = n.get('pack');
  n.delete('pack');
  return [...[...n].map(([key, count]) => ({ key, count })), ...(packs === undefined ? [] : [{ key: 'pack' as const, count: packs }])];
}

// 左栏的筛选：类别(空 = 全部)、状态(空 = 全部)、只看纯数据
export interface Filter {
  category: Category | '';
  state: State | '';
  dataOnly: boolean;
}
export function shownBy(c: Card, f: Filter): boolean {
  return (!f.category || categoriesOf(c).includes(f.category)) && (!f.state || c.state === f.state) && (!f.dataOnly || c.dataOnly);
}

// 安装内容为 content 的包 name 时与已安装组件重复的组件。
// 组合包：同 id 的组件由别的 npm 包提供，或是本地装的(不是开发文件夹、不属于同名的组合包)；
// 单组件包：同 id 的组件属于从 npm 装的别的组合包
export function conflictsOf(name: string, content: MarketContent, rows: readonly ComponentRow[]): ComponentRow[] {
  if (content.kind === 'component') return rows.filter(r => r.id === content.component.id && r.pack !== undefined && r.npm !== undefined && r.npm !== name);
  const ids = content.pack.components.map(c => c.id);
  return rows.filter(r => ids.includes(r.id) && (r.npm !== undefined ? r.npm !== name : !r.dev && r.pack !== name));
}

// 这个包已装的版本(确认框里「将替换已安装的」)：组合包看从 npm 装的这个包，单组件包看同 id 的组件，不能使用的也算；
// 没有、版本无法读取时为 null
export function replacedVersion({ name, content }: MarketItem, { rows, unusable }: Pick<CardSource, 'rows' | 'unusable'>): string | null {
  if (content.kind === 'pack') return (rows.find(r => r.npm === name) ?? unusable.find(u => u.npm === name))?.version ?? null;
  const { id } = content.component;
  return (rows.find(r => r.id === id) ?? unusable.find(u => u.npm === name || u.ids.includes(id)))?.version ?? null;
}
