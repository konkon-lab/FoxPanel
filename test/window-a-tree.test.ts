import test from 'node:test';
import assert from 'node:assert/strict';
import { patches, removed, reply, store } from './window-a-stub.ts';
import type { ComponentForm, ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';
import type { PackNode, TreeItem } from '../components/window-components/src/pack-tree.ts';

const tree = await import('../components/window-components/src/comp-tree.ts');
const { dropLine, filterItems, indexPacks, itemLead, moveUnit } = await import('../components/window-components/src/pack-tree.ts');
const { isOn, lastError, patch, removePack, run, setOn } = await import('../components/window-components/src/ops.ts');

const row = (id: string, form: ComponentForm, of?: string): ComponentRow => ({ id, form, ...(of === undefined ? {} : { of }), name: id.toUpperCase(), on: true, active: true }) as ComponentRow;
// a、b、d 是服务，c 是皮肤；e、f 是挂进 side 的部件，g 是挂进 top 的部件，h 是给 side 数据的
const ROWS = [row('a', 'service'), row('b', 'service'), row('c', 'skin'), row('d', 'service'), row('e', 'part', 'side'), row('f', 'part', 'side'), row('g', 'part', 'top'), row('h', 'data', 'side')];
const find = (id: string): ComponentRow => ROWS.find(r => r.id === id) ?? row(id, 'skin');

// 分组甲里有 a、b、一个没装的 gone、c；分组乙里有 d，默认折叠；e、f、g、h 在顶层；b 重命名过
function reset(): void {
  store.comps.rows = [...ROWS];
  store.settings.components.groups = [{ id: 'g1', name: '甲', ids: ['a', 'b', 'gone', 'c'] }, { id: 'g2', name: '乙', ids: ['d'] }];
  store.settings.components.folded = ['u:g2'];
  store.settings.components.names = { b: '改名' };
  patches.length = 0;
  reply.next = { ok: true };
  lastError.value = '';
  tree.query.value = '';
  tree.resetFolded();
}
// 最近一次保存的分组：各组的成员
const savedGroups = (): Record<string, string[]> => {
  const last = patches.findLast(p => p.kind === 'groups');
  assert.ok(last?.kind === 'groups');
  return Object.fromEntries(last.groups.map(g => [g.id, g.ids]));
};
const ids = (rows: readonly ComponentRow[]): string[] => rows.map(r => r.id);

test('组件树：分组按设置的顺序，没装的成员跳过，不在分组里的在顶层', () => {
  reset();
  assert.deepEqual(tree.tree.value.map(g => [g.key, g.title, ids(g.rows), g.folded, g.defaultFolded]), [
    ['u:g1', '甲', ['a', 'b', 'c'], false, false],
    ['u:g2', '乙', ['d'], true, true],
  ]);
  assert.equal(tree.root.value.key, tree.ROOT_KEY);
  assert.deepEqual(ids(tree.root.value.rows), ['e', 'f', 'g', 'h']);
  assert.equal(tree.groupKey('g1'), 'u:g1');
  assert.equal(tree.findGroup('u:g2')?.group.id, 'g2');
  assert.equal(tree.findGroup(tree.BROKEN_KEY), undefined);
  assert.equal(tree.nameOf(find('a')), 'A');
  assert.equal(tree.nameOf(find('b')), '改名');
});

test('按 id 取显示的名字：组件列表里没有的显示 id', () => {
  reset();
  assert.equal(tree.nameOfId('a'), 'A');
  assert.equal(tree.nameOfId('b'), '改名');
  assert.equal(tree.nameOfId('yanuo.extra'), 'yanuo.extra');
  // 重命名过、但列表里没有的组件也显示 id
  store.settings.components.names = { gone: '留着的名字' };
  assert.equal(tree.nameOfId('gone'), 'gone');
});

test('搜索：按名字和 id 过滤并展开，分组名匹配的分组留着', () => {
  reset();
  tree.query.value = ' D ';
  assert.deepEqual(tree.visibleTree.value.map(g => [g.key, ids(g.rows), g.folded]), [['u:g2', ['d'], false]]);
  assert.deepEqual(ids(tree.visibleRoot.value.rows), []);
  tree.query.value = '甲';
  assert.deepEqual(tree.visibleTree.value.map(g => [g.key, ids(g.rows)]), [['u:g1', []]]);
  tree.query.value = '改名';
  assert.deepEqual(tree.visibleTree.value.map(g => [g.key, ids(g.rows)]), [['u:g1', ['b']]]);
  tree.query.value = 'e';
  assert.deepEqual(ids(tree.visibleRoot.value.rows), ['e']);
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

test('拖到同一分组的组件上：调成员顺序，同类的还调显示次序', () => {
  reset();
  tree.dropOn('a', find('c'), 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['b', 'gone', 'c', 'a'], g2: ['d'] });
  assert.equal(patches.some(p => p.kind === 'order'), false);

  reset();
  tree.dropOn('a', find('b'), 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['b', 'a', 'gone', 'c'], g2: ['d'] });
  assert.deepEqual(patches.filter(p => p.kind === 'order'), [{ kind: 'order', ids: ['b', 'a', 'd'] }]);

  reset();
  tree.dropOn('c', find('a'), 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['c', 'a', 'b', 'gone'], g2: ['d'] });
});

test('拖到别的分组或顶层的组件上：移过去排在它前面；顶层里只调同类的顺序', () => {
  reset();
  tree.dropOn('e', find('b'), 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['a', 'e', 'b', 'gone', 'c'], g2: ['d'] });
  assert.equal(patches.length, 1);

  reset();
  tree.dropOn('a', find('e'), tree.ROOT_KEY);
  assert.deepEqual(savedGroups(), { g1: ['b', 'gone', 'c'], g2: ['d'] });
  assert.equal(patches.length, 1);

  reset();
  tree.dropOn('e', find('f'), tree.ROOT_KEY);
  assert.deepEqual(patches, [{ kind: 'order', ids: ['f', 'e'] }]);
});

test('同类：形式和 of 都相同才调显示次序', () => {
  // 都是部件、挂进的插槽不同
  reset();
  tree.dropOn('e', find('g'), tree.ROOT_KEY);
  assert.deepEqual(patches, []);
  // of 相同、形式不同
  reset();
  tree.dropOn('e', find('h'), tree.ROOT_KEY);
  assert.deepEqual(patches, []);
  // 没有 of 的形式只比形式
  reset();
  store.settings.components.groups = [];
  tree.dropOn('d', find('a'), tree.ROOT_KEY);
  assert.deepEqual(patches, [{ kind: 'order', ids: ['d', 'a', 'b'] }]);
});

test('移进分组、移到顶层、分组换位置', () => {
  reset();
  tree.moveTo('e', 'u:g2');
  assert.deepEqual(savedGroups(), { g1: ['a', 'b', 'gone', 'c'], g2: ['d', 'e'] });
  tree.moveTo('a', 'u:g2', 'd');
  assert.deepEqual(savedGroups(), { g1: ['b', 'gone', 'c'], g2: ['a', 'd'] });
  tree.moveTo('d', tree.ROOT_KEY);
  assert.deepEqual(savedGroups(), { g1: ['a', 'b', 'gone', 'c'], g2: [] });

  patches.length = 0;
  tree.moveTo('e', 'u:none');
  tree.moveGroup('u:none', null);
  assert.equal(patches.length, 0);
  tree.moveGroup('u:g2', 'u:g1');
  assert.deepEqual(Object.keys(savedGroups()), ['g2', 'g1']);
  tree.moveGroup('u:g1', null);
  assert.deepEqual(Object.keys(savedGroups()), ['g2', 'g1']);
});

test('新建、重命名、移除分组；新建分组保存失败时不返回 key', async () => {
  reset();
  const key = await tree.newGroup();
  assert.match(key ?? '', /^u:g[0-9a-z]+$/);
  assert.deepEqual(Object.keys(savedGroups()).length, 3);
  const made = patches.at(-1);
  assert.ok(made?.kind === 'groups');
  assert.deepEqual(made.groups.at(-1), { id: key?.slice(2), name: 'cp.newGroupName', ids: [] });

  reply.next = { ok: false, error: '存不上' };
  assert.equal(await tree.newGroup(), null);
  assert.equal(lastError.value, '存不上');

  reset();
  tree.renameGroup('g1', '  新名  ');
  const renamed = patches.at(-1);
  assert.ok(renamed?.kind === 'groups');
  assert.deepEqual(renamed.groups.map(g => g.name), ['新名', '乙']);
  patches.length = 0;
  tree.renameGroup('g1', '   ');
  assert.equal(patches.length, 0);
  tree.removeGroup('g1');
  assert.deepEqual(savedGroups(), { g2: ['d'] });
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
  { name: 'pack-a', title: '包甲', version: '1.0.0', main: 'm', ids: ['m', 'x', 'y'] },
  { name: 'pack-b', title: { 'zh-Hans': '包乙', en: 'Pack B' }, version: '2.0.0', main: null, ids: ['p', 'q'] },
];
// 分组甲：a、包甲、b；分组乙：d；包乙和 c、e、f、g、h 在顶层
function resetPacks(): void {
  reset();
  store.comps.rows = [...ROWS, ...PACK_ROWS];
  store.comps.packs = PACKS;
  store.settings.components.groups = [{ id: 'g1', name: '甲', ids: ['a', 'm', 'x', 'y', 'b'] }, { id: 'g2', name: '乙', ids: ['d'] }];
  store.settings.components.folded = [];
  store.settings.components.names = {};
}
// 一段里的各项：单个组件是 id，组合包是 [标题行的组件 id 或 null, 下面各行的 id]
const shape = (items: readonly TreeItem[]): unknown[] => items.map(it => (it.kind === 'row' ? it.row.id : [it.pack.main?.id ?? null, ids(it.pack.rows)]));

test('组合包在所在的分组里自成一层：标题行是主组件，子组件按包里的顺序；没有主组件的成员平级', () => {
  resetPacks();
  const g1 = tree.findGroup('u:g1');
  assert.ok(g1);
  assert.deepEqual(shape(g1.items), ['a', ['m', ['x', 'y']], 'b']);
  assert.deepEqual(ids(g1.rows), ['a', 'm', 'x', 'y', 'b']);
  assert.deepEqual(shape(tree.root.value.items), ['c', 'e', 'f', 'g', 'h', [null, ['p', 'q']]]);
  assert.deepEqual(ids(tree.root.value.rows), ['c', 'e', 'f', 'g', 'h', 'p', 'q']);
  const [, a] = g1.items;
  const b = tree.root.value.items.at(-1);
  assert.ok(a?.kind === 'pack' && b?.kind === 'pack');
  assert.equal(tree.packTitle(a.pack), 'M');
  assert.equal(tree.packTitle(b.pack), '包乙');
  assert.equal(tree.findPack('p:pack-b')?.name, 'pack-b');
  assert.equal(tree.findPack('u:g1'), undefined);
  assert.deepEqual(ids(tree.packRows(PACKS[0]!)), ['m', 'x', 'y']);
});

test('组合包的位置以领头的组件为准：子组件没写进分组、写在别的分组里时仍跟着主组件', () => {
  resetPacks();
  store.settings.components.groups = [{ id: 'g1', name: '甲', ids: ['y', 'a'] }, { id: 'g2', name: '乙', ids: ['d', 'm'] }];
  assert.deepEqual(tree.tree.value.map(g => shape(g.items)), [['a'], ['d', ['m', ['x', 'y']]]]);
  assert.deepEqual(ids(tree.root.value.rows), ['b', 'c', 'e', 'f', 'g', 'h', 'p', 'q']);
  // 主组件不在分组里：整个包在顶层
  store.settings.components.groups = [{ id: 'g1', name: '甲', ids: ['x', 'a'] }];
  assert.deepEqual(shape(tree.tree.value[0]?.items ?? []), ['a']);
  assert.deepEqual(shape(tree.root.value.items).filter(Array.isArray), [['m', ['x', 'y']], [null, ['p', 'q']]]);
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
  tree.moveTo('m', 'u:g2');
  assert.deepEqual(savedGroups(), { g1: ['a', 'b'], g2: ['d', 'm', 'x', 'y'] });
  tree.moveTo('m', 'u:g2', 'd');
  assert.deepEqual(savedGroups(), { g1: ['a', 'b'], g2: ['m', 'x', 'y', 'd'] });
  tree.moveTo('m', tree.ROOT_KEY);
  assert.deepEqual(savedGroups(), { g1: ['a', 'b'], g2: ['d'] });
  // 没有主组件的包：拖的是第一个成员
  tree.moveTo('p', 'u:g1', 'b');
  assert.deepEqual(savedGroups(), { g1: ['a', 'm', 'x', 'y', 'p', 'q', 'b'], g2: ['d'] });

  resetPacks();
  tree.dropOn('m', find('b'), 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['a', 'b', 'm', 'x', 'y'], g2: ['d'] });
  resetPacks();
  tree.dropOn('m', find('a'), 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['m', 'x', 'y', 'a', 'b'], g2: ['d'] });
  // 组合包里的组件不调显示次序(a、m 都是服务)
  assert.equal(patches.some(p => p.kind === 'order'), false);
});

test('拖到组合包里的组件上：按落在这个包上算，不落进两个子组件之间', () => {
  resetPacks();
  const x = store.comps.rows.find(r => r.id === 'x');
  const y = store.comps.rows.find(r => r.id === 'y');
  assert.ok(x && y);
  tree.dropOn('a', y, 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['m', 'x', 'y', 'a', 'b'], g2: ['d'] });
  resetPacks();
  tree.dropOn('b', x, 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['a', 'b', 'm', 'x', 'y'], g2: ['d'] });
  resetPacks();
  tree.dropOn('d', x, 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['a', 'd', 'm', 'x', 'y', 'b'], g2: [] });
  resetPacks();
  tree.moveTo('e', 'u:g1', 'y');
  assert.deepEqual(savedGroups(), { g1: ['a', 'e', 'm', 'x', 'y', 'b'], g2: ['d'] });
  // 包拖到自己的子组件上：不动
  resetPacks();
  tree.dropOn('m', y, 'u:g1');
  assert.deepEqual(patches, []);
});

test('子组件不能单独移动：拖到别的分组、分组标题、顶层、别的组件上都不发改动', () => {
  resetPacks();
  tree.moveTo('x', 'u:g2');
  tree.moveTo('x', tree.ROOT_KEY);
  tree.moveTo('q', 'u:g1');
  tree.dropOn('x', find('d'), 'u:g2');
  tree.dropOn('x', find('a'), 'u:g1');
  tree.dropOn('y', find('e'), tree.ROOT_KEY);
  const y = store.comps.rows.find(r => r.id === 'y');
  assert.ok(y);
  tree.dropOn('x', y, 'u:g1');
  assert.deepEqual(patches, []);
});

test('搜索命中子组件时连同标题行一起显示；命中主组件或包名时保留整个组合包', () => {
  resetPacks();
  tree.setFolded('p:pack-a', true);
  const packA = (): PackNode => {
    const it = tree.visibleTree.value[0]?.items.find(x => x.kind === 'pack');
    assert.ok(it?.kind === 'pack');
    return it.pack;
  };
  assert.equal(tree.packFolded(packA()), true);
  tree.query.value = 'y';
  assert.deepEqual(tree.visibleTree.value.map(g => [g.key, shape(g.items), ids(g.rows)]), [['u:g1', [['m', ['y']]], ['m', 'y']]]);
  assert.equal(tree.packFolded(packA()), false);
  tree.query.value = 'm';
  assert.deepEqual(shape(tree.visibleTree.value[0]?.items ?? []), [['m', ['x', 'y']]]);
  tree.query.value = '包乙';
  assert.deepEqual(tree.visibleTree.value, []);
  assert.deepEqual(shape(tree.visibleRoot.value.items), [[null, ['p', 'q']]]);
  tree.query.value = 'q';
  assert.deepEqual(shape(tree.visibleRoot.value.items), [[null, ['q']]]);
  tree.query.value = '';
  tree.resetFolded();
  assert.equal(tree.packFolded(packA()), false);
});

test('搜索后没有主组件的组合包：领头仍是包的领头，按它能挪动整个包', () => {
  resetPacks();
  const index = indexPacks(PACKS, store.comps.rows);
  const packB = tree.root.value.items.filter(it => it.kind === 'pack');
  // 只留 q：领头 p 不在留着的成员里
  const [kept] = filterItems(packB, r => r.id === 'q', () => false);
  assert.ok(kept?.kind === 'pack');
  assert.deepEqual(ids(kept.pack.all), ['q']);
  assert.equal(itemLead(kept), 'p');
  const groups = store.settings.components.groups;
  assert.deepEqual(moveUnit(groups, itemLead(kept), 'g2', 'd', index)?.map(g => g.ids), [['a', 'm', 'x', 'y', 'b'], ['p', 'q', 'd']]);
  // 保留的成员不能单独移动
  assert.equal(moveUnit(groups, 'q', 'g2', 'd', index), null);
  // 有主组件的包只留子组件时领头是主组件
  const [a] = filterItems(tree.findGroup('u:g1')?.items ?? [], r => r.id === 'y', () => false);
  assert.ok(a?.kind === 'pack');
  assert.equal(itemLead(a), 'm');

  // 搜索着的树里按领头拖到分组的组件上
  tree.query.value = 'q';
  const shown = tree.visibleRoot.value.items[0];
  assert.ok(shown?.kind === 'pack');
  assert.equal(itemLead(shown), 'p');
  tree.dropOn(itemLead(shown), find('b'), 'u:g1');
  assert.deepEqual(savedGroups(), { g1: ['a', 'm', 'x', 'y', 'p', 'q', 'b'], g2: ['d'] });
  tree.query.value = '';
});

test('落点线：同一段里往下拖画在目标后面，其余画在前面，拖动项自身位置不绘制落点线', () => {
  assert.equal(dropLine(['a', 'm', 'b'], 'a', 'm'), 'after');
  assert.equal(dropLine(['a', 'm', 'b'], 'b', 'm'), 'before');
  assert.equal(dropLine(['a', 'm', 'b'], 'e', 'm'), 'before');
  assert.equal(dropLine(['a', 'm', 'b'], 'm', 'm'), null);
});

test('列表里的开关和卸载整个组合包', async () => {
  resetPacks();
  setOn({ id: 'x' }, false);
  setOn({ id: 'c', single: 'skin:' }, true);
  setOn({ id: 'c', single: 'skin:' }, false);
  assert.deepEqual(patches, [{ kind: 'on', id: 'x', on: false }, { kind: 'use', id: 'c' }]);
  assert.equal(isOn({ on: true, active: false }), true);
  assert.equal(isOn({ single: 'skin:', on: true, active: false }), false);

  assert.equal(await removePack(PACKS[0]!), true);
  assert.equal(await removePack(PACKS[1]!), true);
  assert.equal(await removePack({ ...PACKS[1]!, ids: [] }), false);
  assert.deepEqual(removed, ['m', 'p']);
  reply.next = { ok: false, error: '卸不掉' };
  assert.equal(await removePack(PACKS[0]!), false);
  assert.equal(lastError.value, '卸不掉');
});
