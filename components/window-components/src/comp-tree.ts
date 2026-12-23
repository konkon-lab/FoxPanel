// 组件页的组件树：顶层和各分组里的项按设置里的分组树排(组件、组合包、分组可交错，分组最多套 GROUP_DEPTH 层)，
// 哪里都没列的组件排在顶层最后；组合包在所属段内单独构成一层(位置以领头组件为准)；以及分组的增删改、折叠、拖动。

import { computed, ref } from 'vue';
import { locale, store, textOf } from '@konkon-lab/foxpanel-window';
import type { ComponentRow, GroupItem, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { GROUP_DEPTH, idsIn, sameTree } from '../../../src/shared/groups.ts';
import { addGroup, dissolved, fits, move, renamed, type Block } from './group-tree.ts';
import { t } from './i18n.ts';
import { patch } from './ops.ts';
import { dropLine, filterItems, flatRows, groupKey, groupsOf, indexPacks, isFollower, isGroupKey, itemKey, itemsOf, leadOf, unitOf, type Folds, type PackNode, type TreeGroup, type TreeRows } from './pack-tree.ts';
import { moveNear } from './values.ts';
import { chosenName, ownName, packKey } from '../../_shared/window/packs.ts';

// 树里各段的 key(selection.group 用它)：分组是 groupKey(id)，其余两段不属于分组；组合包所在层级的 key 为 packKey(包标识)
export { groupKey };
export const BROKEN_KEY = 'd:broken';   // 「加载失败」
export const ROOT_KEY = 'd:root';       // 树的顶层

// 分组标题上的落点：排在它前面、移进它里面、排在它后面
export type Zone = 'before' | 'into' | 'after';

export const query = ref('');

// 组件树里点三角展开 / 收起过的分组和组合包(key → 是否收起，不保存)；没点过的分组按默认折叠，组合包展开
const foldedInTree = ref<Record<string, boolean>>({});

// 组件显示的名字：重命名过的优先
export const nameOf = (r: ComponentRow): string => ownName(r);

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

// 顶层显示的列表：设置里的分组树，其后是树里哪里都没列的组件(按组件顺序；组合包看领头的组件列没列)
const shown = computed<GroupItem[]>(() => {
  const groups = store.settings.components.groups;
  const listed = new Set(idsIn(groups));
  const index = packIndex.value;
  return [...groups, ...store.comps.rows.filter(r => !listed.has(leadOf(r.id, index))).map(r => r.id)];
});

// 顶层(不过滤)：各项里的分组逐层往下
export const root = computed<TreeRows>(() => {
  const folds: Folds = { shown: foldedInTree.value, saved: new Set(store.settings.components.folded) };
  const items = itemsOf(shown.value, new Map(store.comps.rows.map(r => [r.id, r])), packIndex.value, folds);
  return { key: ROOT_KEY, items, rows: flatRows(items) };
});

// 各级的全部分组(不过滤)，按树里从上到下的顺序
export const tree = computed<TreeGroup[]>(() => groupsOf(root.value.items));

// 搜索后的顶层：按名字和 id 过滤，组合包还按包名，分组还按分组名；搜索时分组都展开
export const visibleRoot = computed<TreeRows>(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return root.value;
  const has = (text: string): boolean => text.toLowerCase().includes(q);
  const items = filterItems(root.value.items, { match: r => has(nameOf(r)) || r.id.includes(q), titled: p => has(packName(p.info)), named: g => has(g.title) });
  return { key: ROOT_KEY, items, rows: flatRows(items) };
});

export const findGroup = (key: string): TreeGroup | undefined => tree.value.find(g => g.key === key);

// 树里的一段(不过滤)：顶层或一个分组
const segment = (key: string): TreeRows | undefined => (key === ROOT_KEY ? root.value : findGroup(key));

// 已安装的组合包(key 为其所在层级的 key)
export const findPack = (key: string): PackInfo | undefined => store.comps.packs.find(p => packKey(p.name) === key);

// 组合包里装着的组件，按包里的顺序
export function packRows(p: PackInfo): ComponentRow[] {
  return p.ids.flatMap(id => store.comps.rows.find(r => r.id === id && r.pack === p.name) ?? []);
}

const saveGroups = (groups: GroupItem[]): Promise<boolean> => patch({ kind: 'groups', groups });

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

// 分组里还能不能再建分组：最深一层的不能
export const canNest = (g: TreeGroup): boolean => g.depth < GROUP_DEPTH;

// 新建分组并返回其 key：建在分组 parent 里的最后，不给时建在顶层最后；建不了或保存失败时返回 null
export async function newGroup(parent?: string): Promise<string | null> {
  const to = parent === undefined ? null : findGroup(parent)?.group.id;
  if (to === undefined) return null;
  const id = `g${Date.now().toString(36)}`;
  const groups = addGroup(store.settings.components.groups, { id, name: t('cp.newGroupName'), items: [] }, to);
  return groups && await saveGroups(groups) ? groupKey(id) : null;
}

export function renameGroup(id: string, name: string): void {
  const n = name.trim();
  if (n) void saveGroups(renamed(store.settings.components.groups, id, n));
}

// 移除分组：里面的各项留在原位置，并入上一层
export function removeGroup(id: string): void {
  void saveGroups(dissolved(store.settings.components.groups, id));
}

// 树里一项的 key → 被拖动的一块：分组，或组件所在的块(组合包整体移动)；组合包的子组件不可单独移动，为 null
function draggedBlock(key: string): Block | null {
  if (isGroupKey(key)) {
    const g = findGroup(key);
    return g ? { kind: 'group', id: g.group.id } : null;
  }
  return isFollower(key, packIndex.value) ? null : { kind: 'rows', ids: unitOf(key, packIndex.value) };
}

// 落点旁边的那一块：key 是分组的 key，或组件 id(组合包里的任一组件都代表整个包)
function nearBlock(key: string): Block | undefined {
  if (!isGroupKey(key)) return { kind: 'rows', ids: unitOf(key, packIndex.value) };
  const g = findGroup(key);
  return g && { kind: 'group', id: g.group.id };
}

// 一段的 key → 分组 id(顶层为 null)；没有这一段时为 undefined
const containerOf = (segKey: string): string | null | undefined => (segKey === ROOT_KEY ? null : findGroup(segKey)?.group.id);

// key 这一项能否放进 segKey 这一段(见 group-tree.ts 的 fits)
export function canPlace(key: string, segKey: string): boolean {
  const block = draggedBlock(key);
  const to = containerOf(segKey);
  return block !== null && to !== undefined && fits(store.settings.components.groups, block, to);
}

// 把一项(组件、组合包的领头组件或分组)移进一段(segKey 是 ROOT_KEY 时为顶层)，排在 near 那一项的前面(after 为真时排在后面)；
// 不给 near 时排在最后。移到顶层时，顶层显示的顺序一并记进设置。位置没变时不保存
export function moveTo(key: string, segKey: string, near?: string, after = false): void {
  const block = draggedBlock(key);
  const to = containerOf(segKey);
  if (!block || to === undefined) return;
  const from = to === null ? shown.value : store.settings.components.groups;
  const groups = move(from, block, to, near === undefined ? undefined : nearBlock(near), after);
  if (groups && !sameTree(groups, from)) void saveGroups(groups);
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

// 把 key 这一项拖放到 segKey 段里的 target 上(target 是分组的 key，或组件 id；组合包里的组件代表整个包)：
// 同一段内调整顺序(向下拖动置于其后，向上拖动置于其前)，两个单个的同类组件同时调整显示次序；从别的段拖来时移入该段、置于其前。
// 组合包和分组整体移动；子组件不可单独移动
export function dropOn(key: string, target: string, segKey: string): void {
  const seg = segment(segKey);
  if (!seg) return;
  const index = packIndex.value;
  const near = isGroupKey(target) ? target : leadOf(target, index);
  const keys = seg.items.map(itemKey);
  const side = dropLine(keys, key, near);
  if (!side) return;
  moveTo(key, segKey, near, side === 'after');
  if (keys.includes(key) && ![key, near].some(k => isGroupKey(k) || index.has(k))) reorderAlike(key, near);
}

// key 这一项能否落在分组 target(分组的 key)标题的这一段上：不能落在自己上；移进时要还不是它直接的成员；放得进落点所在的那一段
export function zoneAllowed(key: string, target: string, zone: Zone): boolean {
  const g = findGroup(target);
  if (!g || key === g.key) return false;
  if (zone !== 'into') return canPlace(key, g.parent ?? ROOT_KEY);
  return !g.items.some(it => itemKey(it) === key) && canPlace(key, g.key);
}

// 把 key 这一项拖放到分组 target 的标题上：移进这个分组(排在最后)，或排在它的前面、后面
export function dropOnGroup(key: string, target: string, zone: Zone): void {
  const g = findGroup(target);
  if (!g || !zoneAllowed(key, target, zone)) return;
  if (zone === 'into') moveTo(key, g.key);
  else moveTo(key, g.parent ?? ROOT_KEY, g.key, zone === 'after');
}
