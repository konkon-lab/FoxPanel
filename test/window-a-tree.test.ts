import test from 'node:test';
import assert from 'node:assert/strict';
import { patches, removed, reply, store } from './window-a-stub.ts';
import { EMPTY } from './store-views.ts';
import { applyPatch, sortByTree } from '../src/main/components/settings.ts';
import type { ComponentSettings } from '../src/shared/public/components.ts';
import type { ComponentForm, ComponentRow, GroupItem, Manifest, PackInfo } from '@konkon-lab/foxpanel-sdk';
import type { PackNode, TreeGroup, TreeItem } from '../components/window-components/src/pack-tree.ts';

const tree = await import('../components/window-components/src/comp-tree.ts');
const { dropLine, filterItems, flatRows, groupsOf, itemKey } = await import('../components/window-components/src/pack-tree.ts');
const { isOn, lastError, patch, removePack, run, switchPatch } = await import('../components/window-components/src/ops.ts');
const { BROKEN_KEY } = await import('../components/_shared/window/unusable.ts');

const row = (id: string, form: ComponentForm, of?: string): ComponentRow => ({ id, form, ...(of === undefined ? {} : { of }), name: id.toUpperCase(), on: true, active: true }) as ComponentRow;
// a、b、d 是服务，c 是皮肤；e、f 是挂进 side 的部件，g 是挂进 top 的部件，h 是给 side 数据的
const ROWS = [row('a', 'service'), row('b', 'service'), row('c', 'skin'), row('d', 'service'), row('e', 'part', 'side'), row('f', 'part', 'side'), row('g', 'part', 'top'), row('h', 'data', 'side')];
const group = (id: string, name: string, items: GroupItem[]): GroupItem => ({ id, name, items });

const REST = ['e', 'f', 'g', 'h'];

// 分组甲里有 a、b、一个没装的 gone、c；分组乙里有 d，默认折叠；e、f、g、h 在顶层；b 重命名过
function reset(): void {
  store.comps.rows = [...ROWS];
  store.comps.packs = [];
  store.settings.components.groups = [group('g1', '甲', ['a', 'b', 'gone', 'c']), group('g2', '乙', ['d']), ...REST];
  store.settings.components.folded = ['u:g2'];
  store.settings.components.names = { b: '改名' };
  patches.length = 0;
  reply.next = { ok: true };
  lastError.value = '';
  tree.query.value = '';
  tree.resetFolded();
}
// 分组树的样子：组件是 id，分组是 { 分组 id: 成员 }
type Brief = string | { [id: string]: Brief[] };
const brief = (items: readonly GroupItem[]): Brief[] => items.map(it => (typeof it === 'string' ? it : { [it.id]: brief(it.items) }));
// 最近一次保存的分组树
function saved(): Brief[] {
  const last = patches.findLast(p => p.kind === 'groups');
  assert.ok(last?.kind === 'groups');
  return brief(last.groups);
}
const ids = (rows: readonly ComponentRow[]): string[] => rows.map(r => r.id);
// 搜索后的各级分组
const shownGroups = (): TreeGroup[] => groupsOf(tree.visibleRoot.value.items);

test('组件树：各级按设置里分组树的次序，没装的成员跳过', () => {
  reset();
  assert.deepEqual(tree.tree.value.map(g => [g.key, g.title, ids(g.rows), g.folded, g.defaultFolded, g.depth, g.parent]), [
    ['u:g1', '甲', ['a', 'b', 'c'], false, false, 1, null],
    ['u:g2', '乙', ['d'], true, true, 1, null],
  ]);
  assert.equal(tree.root.value.key, tree.ROOT_KEY);
  assert.deepEqual(tree.root.value.items.map(itemKey), ['u:g1', 'u:g2', 'e', 'f', 'g', 'h']);
  assert.deepEqual(ids(flatRows(tree.root.value.items)), ['e', 'f', 'g', 'h']);
  assert.equal(tree.findGroup('u:g2')?.group.id, 'g2');
  assert.equal(tree.findGroup(BROKEN_KEY), undefined);
  assert.equal(tree.nameOf(ROWS[0]!), 'A');
  assert.equal(tree.nameOf(ROWS[1]!), '改名');
});

// 顶层：e、分组甲(a、分组丙(b、分组丁(c)))、f、分组乙(d)、g、h
function resetNested(): void {
  reset();
  store.settings.components.groups = ['e', group('g1', '甲', ['a', group('g3', '丙', ['b', group('g4', '丁', ['c'])])]), 'f', group('g2', '乙', ['d']), 'g', 'h'];
  store.settings.components.folded = [];
}

test('嵌套分组：同一层里组件和分组交错；分组带层数、上级，直接的成员和连同各级分组里的全部组件', () => {
  resetNested();
  assert.deepEqual(tree.root.value.items.map(itemKey), ['e', 'u:g1', 'f', 'u:g2', 'g', 'h']);
  assert.deepEqual(tree.tree.value.map(g => [g.key, g.depth, g.parent, g.items.map(itemKey), ids(g.rows), ids(g.all)]), [
    ['u:g1', 1, null, ['a', 'u:g3'], ['a'], ['a', 'b', 'c']],
    ['u:g3', 2, 'u:g1', ['b', 'u:g4'], ['b'], ['b', 'c']],
    ['u:g4', 3, 'u:g3', ['c'], ['c'], ['c']],
    ['u:g2', 1, null, ['d'], ['d'], ['d']],
  ]);
  assert.deepEqual(tree.tree.value.map(tree.canNest), [true, true, false, true]);
});

test('搜索：按名字和 id 过滤并展开，分组名匹配的分组留着', () => {
  reset();
  tree.query.value = ' D ';
  assert.deepEqual(shownGroups().map(g => [g.key, ids(g.rows), g.folded]), [['u:g2', ['d'], false]]);
  assert.deepEqual(ids(flatRows(tree.visibleRoot.value.items)), []);
  tree.query.value = '甲';
  assert.deepEqual(shownGroups().map(g => [g.key, ids(g.rows)]), [['u:g1', []]]);
  tree.query.value = '改名';
  assert.deepEqual(shownGroups().map(g => [g.key, ids(g.rows)]), [['u:g1', ['b']]]);
  tree.query.value = 'e';
  assert.deepEqual(ids(flatRows(tree.visibleRoot.value.items)), ['e']);
});

test('搜索嵌套的分组：里面有留下的项时上级分组留着并展开', () => {
  resetNested();
  store.settings.components.folded = ['u:g1', 'u:g3'];
  tree.query.value = 'c';
  assert.deepEqual(tree.visibleRoot.value.items.map(itemKey), ['u:g1']);
  assert.deepEqual(shownGroups().map(g => [g.key, g.items.map(itemKey), ids(g.all), g.folded]), [
    ['u:g1', ['u:g3'], ['c'], false], ['u:g3', ['u:g4'], ['c'], false], ['u:g4', ['c'], ['c'], false],
  ]);
  tree.query.value = '丙';
  assert.deepEqual(shownGroups().map(g => [g.key, g.items.map(itemKey)]), [['u:g1', ['u:g3']], ['u:g3', []]]);
  tree.query.value = '';
});

test('折叠：树里展开收起不保存，默认折叠会保存，树的折叠状态随之更新', () => {
  reset();
  tree.setFolded('u:g2', false);
  assert.deepEqual(tree.tree.value.map(g => [g.folded, g.defaultFolded]), [[false, false], [false, true]]);
  assert.equal(patches.length, 0);
  tree.resetFolded();
  assert.equal(tree.findGroup('u:g2')?.folded, true);
  tree.setDefaultFolded('u:g1', true);
  assert.equal(tree.findGroup('u:g1')?.folded, true);
  assert.deepEqual(patches, [{ kind: 'fold', key: 'u:g1', folded: true }]);
});

test('拖到同一段的组件上：往下拖落在它后面，往上拖落在它前面；一次放下只发一次改动', () => {
  reset();
  tree.dropOn('a', 'c', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['b', 'gone', 'c', 'a'] }, { g2: ['d'] }, ...REST]);
  assert.equal(patches.length, 1);

  reset();
  tree.dropOn('a', 'b', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['b', 'a', 'gone', 'c'] }, { g2: ['d'] }, ...REST]);
  assert.equal(patches.length, 1);

  reset();
  tree.dropOn('c', 'a', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['c', 'a', 'b', 'gone'] }, { g2: ['d'] }, ...REST]);

  reset();
  tree.dropOn('e', 'f', tree.ROOT_KEY);
  assert.deepEqual(saved(), [{ g1: ['a', 'b', 'gone', 'c'] }, { g2: ['d'] }, 'f', 'e', 'g', 'h']);
  assert.equal(patches.length, 1);
});

test('拖到别的分组或顶层的组件上：移过去排在它前面', () => {
  reset();
  tree.dropOn('e', 'b', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['a', 'e', 'b', 'gone', 'c'] }, { g2: ['d'] }, 'f', 'g', 'h']);
  assert.equal(patches.length, 1);

  reset();
  tree.dropOn('a', 'e', tree.ROOT_KEY);
  assert.deepEqual(saved(), [{ g1: ['b', 'gone', 'c'] }, { g2: ['d'] }, 'a', ...REST]);
  assert.equal(patches.length, 1);
});

test('放下之后由核心得出的组件顺序和组件树从上到下的次序相同', () => {
  // 将 key 放到 segKey 段的 target 上，给出核心应用改动后的组件顺序
  const orderAfter = (key: string, target: string, segKey: string): string[] => {
    tree.dropOn(key, target, segKey);
    const before: ComponentSettings = { ...EMPTY, groups: store.settings.components.groups };
    const { groups } = patches.reduce((s, p) => applyPatch(s, p, []), before);
    return sortByTree(ROWS.map(({ id }) => ({ manifest: { id } as Manifest })), groups).map(c => c.manifest.id);
  };
  // 树的次序和行的次序不同时，往下拖仍落在目标后面
  reset();
  store.settings.components.groups = ['d', 'a', 'b', 'c', ...REST];
  assert.deepEqual(orderAfter('d', 'a', tree.ROOT_KEY), ['a', 'd', 'b', 'c', ...REST]);
  // 移到别的分组、移动整个分组时随之改变
  reset();
  assert.deepEqual(orderAfter('d', 'b', 'u:g1'), ['a', 'd', 'b', 'c', ...REST]);
  reset();
  assert.deepEqual(orderAfter('u:g2', 'a', 'u:g1'), ['d', 'a', 'b', 'c', ...REST]);
});

test('移进分组、移到顶层；位置没变、没有这一段时不保存', () => {
  reset();
  tree.moveTo('e', 'u:g2', null);
  assert.deepEqual(saved(), [{ g1: ['a', 'b', 'gone', 'c'] }, { g2: ['d', 'e'] }, 'f', 'g', 'h']);
  tree.moveTo('a', 'u:g2', { near: 'd', side: 'before' });
  assert.deepEqual(saved(), [{ g1: ['b', 'gone', 'c'] }, { g2: ['a', 'd'] }, ...REST]);
  tree.moveTo('a', 'u:g2', { near: 'd', side: 'after' });
  assert.deepEqual(saved(), [{ g1: ['b', 'gone', 'c'] }, { g2: ['d', 'a'] }, ...REST]);
  // 落点旁边的一项不在这一段里：排在最后
  tree.moveTo('a', 'u:g2', { near: 'b', side: 'before' });
  assert.deepEqual(saved(), [{ g1: ['b', 'gone', 'c'] }, { g2: ['d', 'a'] }, ...REST]);
  tree.moveTo('d', tree.ROOT_KEY, null);
  assert.deepEqual(saved(), [{ g1: ['a', 'b', 'gone', 'c'] }, { g2: [] }, ...REST, 'd']);

  patches.length = 0;
  tree.moveTo('e', 'u:none', null);
  tree.moveTo('u:none', 'u:g1', null);
  tree.moveTo('d', 'u:g2', null);
  tree.moveTo('h', tree.ROOT_KEY, null);
  assert.equal(patches.length, 0);
});

test('拖到分组标题上：上段排在它前面，中间移进它里面，下段排在它后面', () => {
  reset();
  tree.dropOnGroup('u:g2', 'u:g1', 'before');
  assert.deepEqual(saved(), [{ g2: ['d'] }, { g1: ['a', 'b', 'gone', 'c'] }, ...REST]);
  tree.dropOnGroup('u:g1', 'u:g2', 'after');
  assert.deepEqual(saved(), [{ g2: ['d'] }, { g1: ['a', 'b', 'gone', 'c'] }, ...REST]);
  tree.dropOnGroup('u:g2', 'u:g1', 'into');
  assert.deepEqual(saved(), [{ g1: ['a', 'b', 'gone', 'c', { g2: ['d'] }] }, ...REST]);
  tree.dropOnGroup('e', 'u:g1', 'into');
  assert.deepEqual(saved(), [{ g1: ['a', 'b', 'gone', 'c', 'e'] }, { g2: ['d'] }, 'f', 'g', 'h']);
  tree.dropOnGroup('d', 'u:g2', 'before');
  assert.deepEqual(saved(), [{ g1: ['a', 'b', 'gone', 'c'] }, 'd', { g2: [] }, ...REST]);

  // 嵌套的分组里：落在它上级的那一段里
  resetNested();
  tree.dropOnGroup('d', 'u:g4', 'after');
  assert.deepEqual(saved(), ['e', { g1: ['a', { g3: ['b', { g4: ['c'] }, 'd'] }] }, 'f', { g2: [] }, 'g', 'h']);
  tree.dropOnGroup('u:g4', 'u:g3', 'before');
  assert.deepEqual(saved(), ['e', { g1: ['a', { g4: ['c'] }, { g3: ['b'] }] }, 'f', { g2: ['d'] }, 'g', 'h']);
});

test('分组拖到组件上：和组件一样分前后，整个分组一起移动', () => {
  reset();
  tree.dropOn('u:g2', 'b', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['a', { g2: ['d'] }, 'b', 'gone', 'c'] }, ...REST]);
  assert.equal(patches.length, 1);
  resetNested();
  tree.dropOn('u:g1', 'f', tree.ROOT_KEY);
  assert.deepEqual(saved(), ['e', 'f', { g1: ['a', { g3: ['b', { g4: ['c'] }] }] }, { g2: ['d'] }, 'g', 'h']);
  tree.dropOn('u:g3', 'a', 'u:g1');
  assert.deepEqual(saved(), ['e', { g1: [{ g3: ['b', { g4: ['c'] }] }, 'a'] }, 'f', { g2: ['d'] }, 'g', 'h']);
});

test('不能放的位置：自己和自己里面、放进去超过 3 层、已是直接成员的分组、自己的标题', () => {
  resetNested();
  const allowed = (key: string, target: string): boolean[] => (['before', 'into', 'after'] as const).map(zone => tree.zoneAllowed(key, target, zone));
  // 甲(3 层高)只能在顶层
  assert.deepEqual(allowed('u:g1', 'u:g2'), [true, false, true]);
  assert.deepEqual(allowed('u:g1', 'u:g3'), [false, false, false]);
  assert.deepEqual(allowed('u:g1', 'u:g1'), [false, false, false]);
  // 乙(1 层高)能进甲、丙，进不了丁；能排在丁的前后(第 3 层)
  assert.deepEqual(allowed('u:g2', 'u:g1'), [true, true, true]);
  assert.deepEqual(allowed('u:g2', 'u:g3'), [true, true, true]);
  assert.deepEqual(allowed('u:g2', 'u:g4'), [true, false, true]);
  // 丙(2 层高)能进乙，也能排在乙的前后(顶层)
  assert.deepEqual(allowed('u:g3', 'u:g2'), [true, true, true]);
  // 组件哪一层都能放；已是直接成员的不再移进
  assert.deepEqual(allowed('d', 'u:g4'), [true, true, true]);
  assert.deepEqual(allowed('a', 'u:g1'), [true, false, true]);
  assert.deepEqual(allowed('nope', 'u:none'), [false, false, false]);
  assert.deepEqual([tree.canPlace('u:g1', 'u:g4'), tree.canPlace('u:g2', 'u:g3'), tree.canPlace('u:g4', tree.ROOT_KEY)], [false, true, true]);

  patches.length = 0;
  tree.dropOnGroup('u:g1', 'u:g4', 'into');
  tree.dropOnGroup('u:g2', 'u:g4', 'into');
  tree.dropOnGroup('u:g3', 'u:g3', 'before');
  tree.dropOn('u:g1', 'b', 'u:g3');
  tree.moveTo('u:g1', 'u:g4', null);
  assert.deepEqual(patches, []);
});

test('新建、重命名、移除分组；新建分组保存失败时不返回 key', async () => {
  reset();
  const key = await tree.newGroup(tree.ROOT_KEY);
  assert.match(key ?? '', /^u:g[0-9a-z]+$/);
  const made = patches.at(-1);
  assert.ok(made?.kind === 'groups');
  assert.equal(made.groups.length, 3 + REST.length);
  assert.deepEqual(made.groups.at(-1), { id: key?.slice(2), name: 'cp.newGroupName', items: [] });

  reply.next = { ok: false, error: '存不上' };
  assert.equal(await tree.newGroup(tree.ROOT_KEY), null);
  assert.equal(lastError.value, '存不上');

  reset();
  tree.renameGroup('g1', '  新名  ');
  const renamed = patches.at(-1);
  assert.ok(renamed?.kind === 'groups');
  assert.deepEqual(renamed.groups.map(g => (typeof g === 'string' ? g : g.name)), ['新名', '乙', ...REST]);
  patches.length = 0;
  tree.renameGroup('g1', '   ');
  assert.equal(patches.length, 0);
  tree.removeGroup('g1');
  assert.deepEqual(saved(), ['a', 'b', 'gone', 'c', { g2: ['d'] }, ...REST]);
});

test('嵌套分组的新建、重命名、移除：新建在指定分组的最后，最深一层里不能再建；移除后成员留在原位置、并入上一层', async () => {
  resetNested();
  const key = await tree.newGroup('u:g3');
  const id = key?.slice(2) ?? '';
  assert.deepEqual(saved(), ['e', { g1: ['a', { g3: ['b', { g4: ['c'] }, { [id]: [] }] }] }, 'f', { g2: ['d'] }, 'g', 'h']);
  patches.length = 0;
  assert.equal(await tree.newGroup('u:g4'), null);
  assert.equal(await tree.newGroup('u:none'), null);
  assert.equal(patches.length, 0);

  tree.renameGroup('g4', '新名');
  const renamed = patches.at(-1);
  assert.ok(renamed?.kind === 'groups');
  assert.deepEqual(tree.tree.value.map(g => g.title), ['甲', '丙', '丁', '乙']);
  tree.removeGroup('g3');
  assert.deepEqual(saved(), ['e', { g1: ['a', 'b', { g4: ['c'] }] }, 'f', { g2: ['d'] }, 'g', 'h']);
  tree.removeGroup('g1');
  assert.deepEqual(saved(), ['e', 'a', { g3: ['b', { g4: ['c'] }] }, 'f', { g2: ['d'] }, 'g', 'h']);
});

test('操作的错误：开始时清掉上一次的，出错时记下，返回是否成功', async () => {
  reset();
  lastError.value = '上一次的';
  const ok = run(Promise.resolve({ ok: true }));
  assert.equal(lastError.value, '');
  assert.equal(await ok, true);
  assert.equal(await run(Promise.resolve({ ok: false, error: '卸不掉' })), false);
  assert.equal(lastError.value, '卸不掉');

  assert.equal(await patch({ kind: 'devMode', on: true }), true);
  assert.equal(lastError.value, '');
  assert.deepEqual(patches, [{ kind: 'devMode', on: true }]);
});

// 组合包「包甲」：主组件 m，子组件 x、y(都是服务)；「包乙」没有主组件，成员 p、q
const PACK_ROWS = [row('m', 'service'), row('x', 'service'), row('y', 'service'), row('p', 'skin'), row('q', 'skin')].map(r => ({ ...r, pack: ['p', 'q'].includes(r.id) ? 'pack-b' : 'pack-a' }));
const PACKS: PackInfo[] = [
  { name: 'pack-a', title: '包甲', version: '1.0.0', main: 'm', ids: ['m', 'x', 'y'], lead: 'm' },
  { name: 'pack-b', title: { 'zh-Hans': '包乙', en: 'Pack B' }, version: '2.0.0', main: null, ids: ['p', 'q'], lead: 'p' },
];
const OUTSIDE = ['c', ...REST, 'p', 'q'];
// 分组甲：a、包甲、b；分组乙：d；c、e、f、g、h 和包乙在顶层
function resetPacks(): void {
  reset();
  store.comps.rows = [...ROWS, ...PACK_ROWS];
  store.comps.packs = PACKS;
  store.settings.components.groups = [group('g1', '甲', ['a', 'm', 'x', 'y', 'b']), group('g2', '乙', ['d']), ...OUTSIDE];
  store.settings.components.folded = [];
  store.settings.components.names = {};
}
// 一段里不是分组的各项：单个组件是 id，组合包是 [标题行的组件 id 或 null, 下面各行的 id]
function shape(items: readonly TreeItem[]): unknown[] {
  return items.flatMap((it): unknown[] => {
    if (it.kind === 'group') return [];
    return [it.kind === 'row' ? it.row.id : [it.pack.main?.id ?? null, ids(it.pack.rows)]];
  });
}
// 一段里的组合包
const packsIn = (items: readonly TreeItem[]): PackNode[] => items.flatMap(it => (it.kind === 'pack' ? [it.pack] : []));

test('组合包在所在的分组里自成一层：标题行是主组件，子组件按包里的顺序；没有主组件的成员平级', () => {
  resetPacks();
  const g1 = tree.findGroup('u:g1');
  assert.ok(g1);
  assert.deepEqual(shape(g1.items), ['a', ['m', ['x', 'y']], 'b']);
  assert.deepEqual(ids(g1.rows), ['a', 'm', 'x', 'y', 'b']);
  assert.deepEqual(shape(tree.root.value.items), ['c', 'e', 'f', 'g', 'h', [null, ['p', 'q']]]);
  assert.deepEqual(ids(flatRows(tree.root.value.items)), ['c', 'e', 'f', 'g', 'h', 'p', 'q']);
  const [a] = packsIn(g1.items);
  const [b] = packsIn(tree.root.value.items);
  assert.ok(a && b);
  assert.equal(tree.packTitle(a), 'M');
  assert.equal(tree.packTitle(b), '包乙');
  assert.equal(tree.findPack('p:pack-b')?.name, 'pack-b');
  assert.equal(tree.findPack('u:g1'), undefined);
  assert.deepEqual(ids(tree.packRows(PACKS[0]!)), ['m', 'x', 'y']);
});

test('组合包的位置以领头的组件为准：子组件写在别的分组里时仍随主组件', () => {
  resetPacks();
  store.settings.components.groups = [group('g1', '甲', ['y', 'a', 'b']), group('g2', '乙', ['d', 'm', 'x']), ...OUTSIDE];
  assert.deepEqual(tree.tree.value.map(g => shape(g.items)), [['a', 'b'], ['d', ['m', ['x', 'y']]]]);
  assert.deepEqual(ids(flatRows(tree.root.value.items)), OUTSIDE);
});

test('领头的组件没装着的组合包不成层；被别的来源盖住、不在包里的组件单独一行', () => {
  resetPacks();
  store.comps.rows = store.comps.rows.filter(r => r.id !== 'm');
  assert.deepEqual(shape(tree.findGroup('u:g1')?.items ?? []), ['a', 'x', 'y', 'b']);
  resetPacks();
  store.comps.packs = [{ ...PACKS[0]!, ids: ['m', 'y'] }, PACKS[1]!];
  assert.deepEqual(shape(tree.findGroup('u:g1')?.items ?? []), ['a', ['m', ['y']], 'x', 'b']);
});

test('拖组合包：整个包一起移到别的分组、顶层，分组内和别的组件换位置时成员保持相邻', () => {
  resetPacks();
  tree.moveTo('m', 'u:g2', null);
  assert.deepEqual(saved(), [{ g1: ['a', 'b'] }, { g2: ['d', 'm', 'x', 'y'] }, ...OUTSIDE]);
  tree.moveTo('m', 'u:g2', { near: 'd', side: 'before' });
  assert.deepEqual(saved(), [{ g1: ['a', 'b'] }, { g2: ['m', 'x', 'y', 'd'] }, ...OUTSIDE]);
  tree.moveTo('m', tree.ROOT_KEY, null);
  assert.deepEqual(saved(), [{ g1: ['a', 'b'] }, { g2: ['d'] }, ...OUTSIDE, 'm', 'x', 'y']);
  // 没有主组件的包：拖的是第一个成员
  tree.moveTo('p', 'u:g1', { near: 'b', side: 'before' });
  assert.deepEqual(saved(), [{ g1: ['a', 'm', 'x', 'y', 'p', 'q', 'b'] }, { g2: ['d'] }, 'c', ...REST]);

  resetPacks();
  tree.dropOn('m', 'b', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['a', 'b', 'm', 'x', 'y'] }, { g2: ['d'] }, ...OUTSIDE]);
  resetPacks();
  tree.dropOn('m', 'a', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['m', 'x', 'y', 'a', 'b'] }, { g2: ['d'] }, ...OUTSIDE]);
  assert.equal(patches.length, 1);
});

test('拖到组合包上：排在整个包的前面或后面，不落进两个子组件之间', () => {
  resetPacks();
  tree.dropOn('a', 'm', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['m', 'x', 'y', 'a', 'b'] }, { g2: ['d'] }, ...OUTSIDE]);
  resetPacks();
  tree.dropOn('b', 'm', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['a', 'b', 'm', 'x', 'y'] }, { g2: ['d'] }, ...OUTSIDE]);
  resetPacks();
  tree.dropOn('d', 'm', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['a', 'd', 'm', 'x', 'y', 'b'] }, { g2: [] }, ...OUTSIDE]);
  resetPacks();
  tree.moveTo('e', 'u:g1', { near: 'y', side: 'before' });
  assert.deepEqual(saved(), [{ g1: ['a', 'e', 'm', 'x', 'y', 'b'] }, { g2: ['d'] }, 'c', 'f', 'g', 'h', 'p', 'q']);
  // 分组排在组合包后面：落在包的最后一个成员后面
  resetPacks();
  tree.moveTo('u:g2', 'u:g1', { near: 'x', side: 'after' });
  assert.deepEqual(saved(), [{ g1: ['a', 'm', 'x', 'y', { g2: ['d'] }, 'b'] }, ...OUTSIDE]);
  // 包拖到自己上：位置不变
  resetPacks();
  tree.dropOn('m', 'm', 'u:g1');
  assert.deepEqual(patches, []);
});

test('子组件不能单独移动：拖到别的分组、分组标题、顶层、别的组件上都不发改动', () => {
  resetPacks();
  tree.moveTo('x', 'u:g2', null);
  tree.moveTo('x', tree.ROOT_KEY, null);
  tree.moveTo('q', 'u:g1', null);
  tree.dropOnGroup('x', 'u:g2', 'into');
  tree.dropOnGroup('x', 'u:g2', 'before');
  tree.dropOn('x', 'd', 'u:g2');
  tree.dropOn('x', 'a', 'u:g1');
  tree.dropOn('y', 'e', tree.ROOT_KEY);
  tree.dropOn('x', 'm', 'u:g1');
  assert.deepEqual(patches, []);
});

test('搜索命中子组件时连同标题行一起显示；命中主组件或包名时保留整个组合包', () => {
  resetPacks();
  tree.setFolded('p:pack-a', true);
  const packA = (): PackNode => {
    const [p] = packsIn(shownGroups()[0]?.items ?? []);
    assert.ok(p);
    return p;
  };
  assert.equal(tree.packFolded(packA()), true);
  tree.query.value = 'y';
  assert.deepEqual(shownGroups().map(g => [g.key, shape(g.items), ids(g.rows)]), [['u:g1', [['m', ['y']]], ['m', 'y']]]);
  assert.equal(tree.packFolded(packA()), false);
  tree.query.value = 'm';
  assert.deepEqual(shape(shownGroups()[0]?.items ?? []), [['m', ['x', 'y']]]);
  tree.query.value = '包乙';
  assert.deepEqual(shownGroups(), []);
  assert.deepEqual(shape(tree.visibleRoot.value.items), [[null, ['p', 'q']]]);
  tree.query.value = 'q';
  assert.deepEqual(shape(tree.visibleRoot.value.items), [[null, ['q']]]);
  tree.query.value = '';
  tree.resetFolded();
  assert.equal(tree.packFolded(packA()), false);
});

test('搜索后没有主组件的组合包：领头仍是包的领头，按它能挪动整个包', () => {
  resetPacks();
  const never = (): boolean => false;
  const packB = tree.root.value.items.filter(it => it.kind === 'pack');
  // 只留 q：领头 p 不在留着的成员里
  const [kept] = filterItems(packB, { match: r => r.id === 'q', titled: never, named: never });
  assert.ok(kept?.kind === 'pack');
  assert.deepEqual(ids(kept.pack.all), ['q']);
  assert.equal(itemKey(kept), 'p');
  tree.moveTo(itemKey(kept), 'u:g2', { near: 'd', side: 'before' });
  assert.deepEqual(saved(), [{ g1: ['a', 'm', 'x', 'y', 'b'] }, { g2: ['p', 'q', 'd'] }, 'c', ...REST]);
  // 保留的成员不能单独移动
  patches.length = 0;
  tree.moveTo('q', 'u:g2', { near: 'd', side: 'before' });
  assert.deepEqual(patches, []);
  // 有主组件的包只留子组件时领头是主组件
  const [a] = filterItems(tree.findGroup('u:g1')?.items ?? [], { match: r => r.id === 'y', titled: never, named: never });
  assert.ok(a?.kind === 'pack');
  assert.equal(itemKey(a), 'm');

  // 搜索着的树里按领头拖到分组的组件上
  tree.query.value = 'q';
  const shown = tree.visibleRoot.value.items[0];
  assert.ok(shown?.kind === 'pack');
  assert.equal(itemKey(shown), 'p');
  tree.dropOn(itemKey(shown), 'b', 'u:g1');
  assert.deepEqual(saved(), [{ g1: ['a', 'm', 'x', 'y', 'p', 'q', 'b'] }, { g2: ['d'] }, 'c', ...REST]);
  tree.query.value = '';
});

test('落点线：同一段里往下拖画在目标后面，其余画在前面，拖动项自身位置不绘制落点线', () => {
  assert.equal(dropLine(['a', 'm', 'b'], 'a', 'm'), 'after');
  assert.equal(dropLine(['a', 'm', 'b'], 'b', 'm'), 'before');
  assert.equal(dropLine(['a', 'm', 'b'], 'e', 'm'), 'before');
  assert.equal(dropLine(['a', 'm', 'b'], 'm', 'm'), null);
  assert.equal(dropLine(['a', 'u:g', 'b'], 'u:g', 'b'), 'after');
});

test('组件的开关：同类只用一个的组件，打开是选用、关闭是该类均不使用，其余的组件是开和关；卸载整个组合包', async () => {
  resetPacks();
  assert.deepEqual([true, false].map(on => switchPatch({ id: 'x' }, on)), [{ kind: 'on', id: 'x', on: true }, { kind: 'on', id: 'x', on: false }]);
  assert.deepEqual([true, false].map(on => switchPatch({ id: 'c', single: 'skin:' }, on)), [{ kind: 'choose', key: 'skin:', id: 'c' }, { kind: 'none', key: 'skin:' }]);
  assert.equal(isOn({ on: true, active: false }), true);
  assert.equal(isOn({ single: 'skin:', on: true, active: false }), false);

  assert.equal(await removePack(PACKS[0]!), true);
  assert.equal(await removePack(PACKS[1]!), true);
  assert.deepEqual(removed, ['m', 'p']);
  reply.next = { ok: false, error: '卸不掉' };
  assert.equal(await removePack(PACKS[0]!), false);
  assert.equal(lastError.value, '卸不掉');
});
