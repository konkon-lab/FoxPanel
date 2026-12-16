// 组件页的组件树：设置里的分组按顺序排，不在分组里的组件在顶层排在分组后面，加载失败的放最后；
// 组合包在所属段内单独构成一层(位置以领头组件为准)；以及分组的增删改、折叠、拖动。

import { computed, ref } from 'vue';
import { locale, store, textOf } from '@konkon-lab/foxpanel-window';
import type { ComponentGroup, ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { patch } from './ops.ts';
import { filterItems, flatRows, indexPacks, isFollower, itemsOf, leadOf, moveUnit, reorderUnit, type PackNode, type TreeItem } from './pack-tree.ts';
import { moveNear } from './values.ts';
import { chosenName, ownName, packKey } from '../../_shared/window/packs.ts';

// 树里各段的 key(nav.group 和设置里的 folded 用它)：分组是 groupKey(id)，其余两段不属于分组；组合包所在层级的 key 为 packKey(包标识)
export const groupKey = (id: string): string => `u:${id}`;
export const BROKEN_KEY = 'd:broken';   // 「加载失败」
export const ROOT_KEY = 'd:root';       // 树的顶层

// 树里的一段组件行：一个分组，或顶层
export interface TreeRows {
  key: string;
  rows: ComponentRow[];   // 这一段的全部组件，平铺
  items: TreeItem[];      // 这一段的各项：单个组件，或一个组合包
}

export interface TreeGroup extends TreeRows {
  title: string;
  group: ComponentGroup;  // 设置里的这个分组
  folded: boolean;        // 组件树里是否收起着
  defaultFolded: boolean; // 打开组件页时是否收起(分组设置里的「默认折叠」)
}

export const query = ref('');

// 组件树里点三角展开 / 收起过的分组和组合包(key → 是否收起，不保存)；没点过的分组按默认折叠，组合包展开
const foldedInTree = ref<Record<string, boolean>>({});

// 组件显示的名字：重命名过的优先
export const nameOf = (r: ComponentRow): string => ownName(r);

// 一个组件 id 显示的名字；组件列表里没有这个组件时显示 id
export function nameOfId(id: string): string {
  const r = store.comps.rows.find(x => x.id === id);
  return r ? nameOf(r) : id;
}

// 一个被选用的组件 id 显示的名字(组合包的子组件显示主组件的名字)；组件列表里没有这个组件时显示 id
export function chosenNameOfId(id: string): string {
  const r = store.comps.rows.find(x => x.id === id);
  return r ? chosenName(r) : id;
}

// 组合包的名字(pack.json 的 name)
export const packName = (p: PackInfo): string => textOf(p.title, locale.value);

// 组合包标题行上的字：主组件的名字，没有主组件时是包名
export const packTitle = (p: PackNode): string => (p.main ? nameOf(p.main) : packName(p.info));

// 组件 id → 它属于的组合包
const packIndex = computed(() => indexPacks(store.comps.packs, store.comps.rows));

// 分组(不过滤)
export const tree = computed<TreeGroup[]>(() => {
  const s = store.settings.components;
  const byId = new Map(store.comps.rows.map(r => [r.id, r]));
  const folded = new Set(s.folded);
  return s.groups.map(g => {
    const key = groupKey(g.id);
    const items = itemsOf(g.ids, byId, packIndex.value);
    return { key, title: g.name, group: g, items, rows: flatRows(items), folded: foldedInTree.value[key] ?? folded.has(key), defaultFolded: folded.has(key) };
  });
});

// 顶层：不在任何分组里的组件，按组件顺序；组合包看领头的组件在不在分组里
export const root = computed<TreeRows>(() => {
  const grouped = new Set(store.settings.components.groups.flatMap(g => g.ids));
  const index = packIndex.value;
  const loose = store.comps.rows.filter(r => !grouped.has(leadOf(r.id, index)));
  const items = itemsOf(loose.map(r => r.id), new Map(loose.map(r => [r.id, r])), index);
  return { key: ROOT_KEY, items, rows: flatRows(items) };
});

// 搜索的字过滤一段里的各项：按名字和 id；组合包还按包名
function search(items: readonly TreeItem[], q: string): TreeItem[] {
  const has = (text: string): boolean => text.toLowerCase().includes(q);
  return filterItems(items, r => has(nameOf(r)) || r.id.includes(q), p => has(packName(p.info)));
}

// 搜索后的树：按名字和 id 过滤，搜索时都展开
export const visibleTree = computed<TreeGroup[]>(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return tree.value;
  return tree.value
    .map(g => {
      const items = search(g.items, q);
      return { ...g, folded: false, items, rows: flatRows(items) };
    })
    .filter(g => g.rows.length || g.title.toLowerCase().includes(q));
});

// 搜索后的顶层
export const visibleRoot = computed<TreeRows>(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return root.value;
  const items = search(root.value.items, q);
  return { key: ROOT_KEY, items, rows: flatRows(items) };
});

export const findGroup = (key: string): TreeGroup | undefined => tree.value.find(g => g.key === key);

// 已安装的组合包(key 为其所在层级的 key)
export const findPack = (key: string): PackInfo | undefined => store.comps.packs.find(p => packKey(p.name) === key);

// 组合包里装着的组件，按包里的顺序
export function packRows(p: PackInfo): ComponentRow[] {
  return p.ids.flatMap(id => store.comps.rows.find(r => r.id === id && r.pack === p.name) ?? []);
}

const saveGroups = (groups: ComponentGroup[]): Promise<boolean> => patch({ kind: 'groups', groups });

// 组件树里展开 / 收起一个分组或组合包(不保存)
export function setFolded(key: string, folded: boolean): void {
  foldedInTree.value = { ...foldedInTree.value, [key]: folded };
}

// 组合包那一层在组件树里是否收起着；搜索时都展开
export const packFolded = (p: PackNode): boolean => !query.value.trim() && (foldedInTree.value[packKey(p.info.name)] ?? false);

// 各分组回到默认折叠、组合包都展开(打开组件页时)
export function resetFolded(): void {
  foldedInTree.value = {};
}

// 修改分组的默认折叠状态，组件树同步更新
export function setDefaultFolded(key: string, folded: boolean): void {
  setFolded(key, folded);
  void patch({ kind: 'fold', key, folded });
}

// 把分组拖到另一个分组前面(before 为空时放到最后)
export function moveGroup(key: string, before: string | null): void {
  const all = store.settings.components.groups;
  const moving = all.find(g => groupKey(g.id) === key);
  if (!moving) return;
  const rest = all.filter(g => g !== moving);
  const at = before ? rest.findIndex(g => groupKey(g.id) === before) : -1;
  rest.splice(at < 0 ? rest.length : at, 0, moving);
  void saveGroups(rest);
}

// 新建分组并返回其 key；保存失败时返回 null
export async function newGroup(): Promise<string | null> {
  const id = `g${Date.now().toString(36)}`;
  const ok = await saveGroups([...store.settings.components.groups, { id, name: t('cp.newGroupName'), ids: [] }]);
  return ok ? groupKey(id) : null;
}

export function renameGroup(id: string, name: string): void {
  const n = name.trim();
  if (!n) return;
  void saveGroups(store.settings.components.groups.map(g => (g.id === id ? { ...g, name: n } : g)));
}

// 移除分组：里面的组件到树的顶层
export function removeGroup(id: string): void {
  void saveGroups(store.settings.components.groups.filter(g => g.id !== id));
}

// 把组件移进分组(key 是 ROOT_KEY 时移到顶层)；before = 排在这个组件前面。
// 组合包整体移动(id 为其领头组件)；子组件不可单独移动
export function moveTo(id: string, key: string, before?: string): void {
  const all = store.settings.components.groups;
  const to = key === ROOT_KEY ? null : all.find(g => groupKey(g.id) === key)?.id;
  if (to === undefined) return;
  const groups = moveUnit(all, id, to, before, packIndex.value);
  if (groups) void saveGroups(groups);
}

// 两个组件同类：形式和 of 都相同
const alike = (a: ComponentRow, b: ComponentRow): boolean => a.form === b.form && a.of === b.of;

// 同类组件的显示次序：将 id 移至 target 相邻位置
function reorderAlike(id: string, target: string): void {
  const rows = store.comps.rows;
  const from = rows.find(r => r.id === id);
  const to = rows.find(r => r.id === target);
  if (!from || !to || !alike(from, to) || id === target) return;
  const same = rows.filter(r => alike(r, from)).map(r => r.id);
  void patch({ kind: 'order', ids: moveNear(same, id, target) });
}

// 拖放到某组件上(key 为其所在段)：同一分组内调整成员顺序，同类组件同时调整显示次序；跨分组(含顶层)时移入目标分组。
// 组合包整体移动，放置到其他组合包的成员上时视为放置到该组合包；子组件不可单独移动；组合包内的组件不调整显示次序
export function dropOn(id: string, target: ComponentRow, key: string): void {
  const index = packIndex.value;
  if (isFollower(id, index) || leadOf(target.id, index) === id) return;
  const from = tree.value.find(g => g.rows.some(r => r.id === id));
  if ((from?.key ?? ROOT_KEY) !== key) return moveTo(id, key, target.id);
  if (from) {
    const ids = reorderUnit(from.group.ids, id, target.id, index);
    if (ids) void saveGroups(store.settings.components.groups.map(g => (g.id === from.group.id ? { ...g, ids } : g)));
  }
  if (!index.has(id) && !index.has(target.id)) reorderAlike(id, target.id);
}
