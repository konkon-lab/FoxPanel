import test from 'node:test';
import assert from 'node:assert/strict';
import { Active, inOrder, kept, singleOf, withoutEvery } from '../src/main/components/active.ts';
import type { Installed } from '../src/main/components/package.ts';
import { componentRows } from '../src/main/components/rows.ts';
import { openDependencies } from '../src/main/components/settings.ts';
import type { ComponentSettings } from '../src/shared/public/components.ts';
import { EMPTY, installed } from './store-views.ts';

// 在用与生效的判定：组件在内存里，由清单直接得出，不读磁盘。

// 只在这次运行加载的组件
const extraOf = (id: string, extra: Record<string, unknown>): Installed => ({ ...installed(id, extra), source: { kind: 'session' } });

const service = (provides: string[], more: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ main: 'main.js', provides: Object.fromEntries(provides.map(name => [name, {}])), ...more });
const part = (slot: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ page: 'page.js', slot, ...more });
const panel = (slots: Record<string, unknown>): Record<string, unknown> => ({ panel: { page: 'panel.js', width: 480, height: 200, slots } });
const picking = (name: string): Record<string, unknown> =>
  ({ config: { type: 'object', dict: { provider: { type: 'string', meta: { description: 'p', role: 'provider', service: name } } } } });

const idsOf = (list: readonly Installed[]): string[] => list.map(c => c.manifest.id);
const used = (loaded: readonly Installed[], s: ComponentSettings): string[] => idsOf(new Active(loaded, s).list);

test('组件顺序：按分组树从上到下，没列的按 id 排在后面，只在这次运行加载的排在最前', () => {
  const list = [installed('a.two', part('sidepage')), installed('a.one', part('sidepage')), extraOf('dev.x', part('sidepage')), installed('a.three', part('sidepage')), installed('a.four', part('sidepage'))];
  const inner = { id: 'in', name: '里', items: ['a.four'] };
  assert.deepEqual(idsOf(inOrder(list, [{ id: 'g', name: '组', items: [inner, 'a.three'] }, 'dev.x'])), ['dev.x', 'a.four', 'a.three', 'a.one', 'a.two']);
});

test('开关和顺序：关掉的不加载；单选插槽的部件有选用记录时只算记录里的那个，没有记录时仅当启用的恰为一个时才计入；可同时启用多块面板', () => {
  const loaded = [
    installed('yanuo.cand-a', part('candidates')), installed('yanuo.cand-b', part('candidates')),
    installed('yanuo.quick', part('sidepage')), installed('yanuo.numpad', part('sidepage')),
    installed('yanuo.kb-a', panel({ candidates: { single: true }, sidepage: {} })), installed('yanuo.kb-b', panel({})),
  ];
  const ids = (x: ComponentSettings): string[] => used(loaded, x);
  const rest = ['yanuo.quick', 'yanuo.numpad', 'yanuo.kb-b', 'yanuo.kb-a'];
  const s = { ...EMPTY, groups: ['yanuo.cand-b', 'yanuo.cand-a', ...rest] };
  // 两个都开着、没有选用记录：都不在用；侧栏页的插槽不是单选的，两个都在用
  assert.deepEqual(ids(s), rest);
  // 启用的恰为一个：即为该组件，排序靠后亦然
  const off = { ...s, off: ['yanuo.cand-b', 'yanuo.quick', 'yanuo.kb-b'] };
  assert.deepEqual(ids(off), ['yanuo.cand-a', 'yanuo.numpad', 'yanuo.kb-a']);
  assert.deepEqual(ids({ ...s, off: ['yanuo.cand-a', 'yanuo.cand-b'] }), rest);
  // 有选用记录：仅记录中的组件在用；该组件停用时这个插槽没有在用的部件
  const chosen = { ...s, chosen: { 'slot:candidates': 'yanuo.cand-a' } };
  assert.deepEqual(ids(chosen), ['yanuo.cand-a', ...rest]);
  assert.deepEqual(ids({ ...chosen, off: ['yanuo.cand-a'] }), rest);
  // 只用一个的组件在选用记录里的键
  const keyOf = (id: string): string | null => singleOf(loaded, loaded.find(c => c.manifest.id === id)?.manifest ?? assert.fail(id));
  assert.deepEqual(['yanuo.cand-a', 'yanuo.quick', 'yanuo.kb-a'].map(keyOf), ['slot:candidates', null, null]);
});

test('单选的类里不是选用的那个不算在用：依赖其服务的组件同样不计入；同类中剩余恰为一个时即为该组件', () => {
  // 两个皮肤，其中一个还提供 paint 服务；两个候选栏，其中一个要 paint
  const loaded = [
    installed('a.kb', panel({ candidates: { single: true } })),
    installed('a.skin', { skin: 'skin.css' }), installed('b.skin', { skin: 'skin.css', page: 'page.js', provides: { paint: {} } }),
    installed('a.cand', part('candidates', { requires: { paint: {} } })), installed('b.cand', part('candidates')),
  ];
  const ids = (chosen: ComponentSettings['chosen']): string[] => used(loaded, { ...EMPTY, chosen }).sort();
  // 选用的皮肤不提供 paint：要它的候选栏不算，剩余的候选栏为唯一项
  assert.deepEqual(ids({ 'skin:': 'a.skin' }), ['a.kb', 'a.skin', 'b.cand']);
  // 选用提供 paint 的皮肤：两个候选栏都能用、没有选用记录，都不算
  assert.deepEqual(ids({ 'skin:': 'b.skin' }), ['a.kb', 'b.skin']);
  assert.deepEqual(ids({ 'skin:': 'b.skin', 'slot:candidates': 'a.cand' }), ['a.cand', 'a.kb', 'b.skin']);
  // 皮肤也没有选用记录：两类都不止一个，都不算
  assert.deepEqual(ids({}), ['a.kb']);
});

test('必需的服务没有在用的提供者：逐层依赖它的组件均不计入；可选的服务没有提供者时照常计入', () => {
  const loaded = [
    installed('a.net', service(['net'])), installed('a.cloud', service(['cloud'], { requires: { net: {} } })),
    installed('a.out', service(['output'], { requires: { cloud: {} } })), installed('a.log', service(['log'], { requires: { cloud: { optional: true } } })),
  ];
  assert.deepEqual(used(loaded, EMPTY), ['a.cloud', 'a.log', 'a.net', 'a.out']);
  const a = new Active(loaded, { ...EMPTY, off: ['a.net'] });
  assert.deepEqual(idsOf(a.list), ['a.log']);
  assert.deepEqual([a.has('a.log'), a.has('a.cloud'), a.has('a.none')], [true, false, false]);
  // 没在用的仍能按 id 取得
  assert.deepEqual([a.get('a.cloud')?.manifest.id, a.get('a.none')], ['a.cloud', undefined]);
});

test('连带启用依赖：同名提供者均已启用且未选用时，不按读取顺序启用其中一方的依赖', () => {
  const user = installed('a.user', service(['editor'], { requires: { cloud: {} } }));
  const a = installed('a.cloud', service(['cloud'], { requires: { 'net-a': {} } }));
  const b = installed('b.cloud', service(['cloud'], { requires: { 'net-b': {} } }));
  const nets = [installed('a.net', service(['net-a'])), installed('b.net', service(['net-b']))];
  const s = { ...EMPTY, off: ['a.net', 'b.net'] };
  for (const providers of [[a, b], [b, a]]) {
    const loaded = [user, ...providers, ...nets];
    assert.equal(openDependencies(s, 'a.user', loaded), s);
    assert.deepEqual(openDependencies({ ...s, chosen: { cloud: 'b.cloud' } }, 'a.user', loaded).off, ['a.net']);
    assert.deepEqual(openDependencies({ ...s, off: [...s.off, 'a.cloud'] }, 'a.user', loaded).off, ['a.net', 'a.cloud']);
  }
});

test('连带启用依赖：仅本次运行加载的提供者优先，every 服务遍历所有已启用的提供者', () => {
  const user = installed('a.user', service(['editor'], { requires: { cloud: {} } }));
  const loaded = [
    user, installed('a.cloud', service(['cloud'], { requires: { 'net-a': {} } })),
    extraOf('dev.cloud', service(['cloud'], { requires: { 'net-b': {} } })),
    installed('a.net', service(['net-a'])), installed('b.net', service(['net-b'])),
  ];
  const s = { ...EMPTY, off: ['a.net', 'b.net'] };
  assert.deepEqual(openDependencies({ ...s, chosen: { cloud: 'a.cloud' } }, 'a.user', loaded).off, ['a.net']);
  const every = installed('b.user', service(['viewer'], { requires: { cloud: { every: true } } }));
  assert.deepEqual(openDependencies(s, 'a.user', [...loaded, every]).off, []);
  const off = { ...EMPTY, off: ['a.cloud', 'b.cloud'] };
  const a = installed('a.cloud', service(['cloud']));
  assert.deepEqual(openDependencies(off, 'b.user', [every, a]).off, ['b.cloud']);
  assert.equal(openDependencies(off, 'b.user', [every, a, installed('b.cloud', service(['cloud']))]), off);
});

test('远程服务的提供者：开着的组件里清单 provides 有这个名字的，按组件顺序；关着的、要的服务没开的不算', () => {
  const loaded = [
    installed('a.vr', service(['panels'])), installed('b.desk', service(['panels', 'desk'])),
    installed('c.needy', service(['panels'], { requires: { cloud: {} } })), installed('d.side', part('sidepage')),
  ];
  const providers = (name: string, s: ComponentSettings): string[] => new Active(loaded, s).providers(name);
  let s: ComponentSettings = { ...EMPTY, groups: ['a.vr', 'b.desk', 'c.needy', 'd.side'] };
  assert.deepEqual(providers('panels', s), ['a.vr', 'b.desk']);
  assert.deepEqual([providers('desk', s), providers('cloud', s), providers('d.side', s)], [['b.desk'], [], []]);
  // 顺序变化时随之变化；排在首位的停用后，其后一个排在首位
  s = { ...s, groups: ['b.desk', 'a.vr', 'c.needy', 'd.side'] };
  assert.deepEqual(providers('panels', s), ['b.desk', 'a.vr']);
  s = { ...s, off: ['b.desk'] };
  assert.deepEqual([providers('panels', s), providers('desk', s)], [['a.vr'], []]);
});

test('生效的提供者：有选用记录时仅认记录中的组件，没有时在用的恰为一个才算；全部提供者都用的名字没有唯一的一个', () => {
  const loaded = [
    installed('a.synth', service(['synth', 'notes'])), installed('b.synth', service(['synth', 'notes'])),
    installed('a.ime', service(['ime'], { requires: { notes: { optional: true, every: true } } })),
  ];
  const of = (s: Partial<ComponentSettings>): Active => new Active(loaded, { ...EMPTY, ...s });
  const seen = (a: Active): unknown => [a.servingId('synth'), idsOf(a.effective('synth'))];
  assert.deepEqual(seen(of({})), [undefined, []]);
  assert.deepEqual(seen(of({ off: ['a.synth'] })), ['b.synth', ['b.synth']]);
  assert.deepEqual(seen(of({ chosen: { synth: 'a.synth' } })), ['a.synth', ['a.synth']]);
  // 记录中的组件停用、未安装：没有生效的，不改用其他组件
  assert.deepEqual(seen(of({ chosen: { synth: 'a.synth' }, off: ['a.synth'] })), [undefined, []]);
  assert.deepEqual(seen(of({ chosen: { synth: 'x.none' }, off: ['a.synth'] })), [undefined, []]);
  // 全部都用：在用的均算正在提供；写了 every 的组件停用时同样如此，选用记录不起作用
  for (const off of [[], ['a.ime']]) {
    const a = of({ off, chosen: { notes: 'a.synth' } });
    assert.deepEqual([a.isEvery('notes'), a.isEvery('synth'), a.servingId('notes'), idsOf(a.effective('notes'))], [true, false, undefined, ['a.synth', 'b.synth']]);
  }
});

test('只在这次运行加载的组件：不受开关限制，排在最前；同类里、同名的提供者里、同一插槽的面板里均以它为准，不能选用，不计入唯一的候选', () => {
  const loaded = [
    installed('a.vr', service(['panels'])), installed('a.pick', service(['x'], picking('panels'))),
    installed('a.skin', { skin: 'skin.css' }), installed('a.kb', panel({ sidepage: {} })),
    extraOf('dev.vr', service(['panels'])), extraOf('dev.skin', { skin: 'skin.css' }), extraOf('dev.kb', panel({ sidepage: {} })),
  ];
  const s: ComponentSettings = { ...EMPTY, off: ['dev.vr'], chosen: { panels: 'a.vr', 'skin:': 'a.skin', 'panel:sidepage': 'a.kb' } };
  const a = new Active(loaded, s);
  assert.deepEqual(idsOf(a.list), ['dev.vr', 'dev.skin', 'dev.kb', 'a.kb', 'a.pick', 'a.vr']);
  assert.deepEqual(idsOf(a.all), ['a.vr', 'a.pick', 'a.skin', 'a.kb']);
  assert.deepEqual([a.servingId('panels'), a.owners().get('sidepage')?.manifest.id], ['dev.vr', 'dev.kb']);
  // 交给组件代码的值与生效的提供者一致；列表里显示的是选用记录中的组件
  const pick = a.get('a.pick')?.manifest ?? assert.fail();
  assert.deepEqual([a.configFor(pick), a.listedConfig(pick)], [{ provider: 'dev.vr' }, { provider: 'a.vr' }]);
  // 没有选用记录时同样以它为准
  const plain = new Active(loaded, EMPTY);
  assert.deepEqual([idsOf(plain.list), plain.servingId('panels'), plain.owners().get('sidepage')?.manifest.id], [idsOf(a.list), 'dev.vr', 'dev.kb']);
  assert.deepEqual(Object.fromEntries(plain.sole()), { panels: 'a.vr', x: 'a.pick', 'skin:': 'a.skin', 'panel:sidepage': 'a.kb' });
});

test('只在这次运行加载的组件缺少必需的服务：不在用，同类和同名的提供者按选用记录和唯一的候选判断', () => {
  const needy = { requires: { cloud: {} } };
  const loaded = [
    installed('a.vr', service(['panels'])), installed('b.vr', service(['panels'])), installed('a.skin', { skin: 'skin.css' }),
    extraOf('dev.vr', service(['panels'], needy)), extraOf('dev.skin', { skin: 'skin.css', ...needy }),
  ];
  const seen = (chosen: ComponentSettings['chosen']): unknown => {
    const a = new Active(loaded, { ...EMPTY, chosen });
    return [idsOf(a.list), a.servingId('panels')];
  };
  assert.deepEqual(seen({}), [['a.skin', 'a.vr', 'b.vr'], undefined]);
  assert.deepEqual(seen({ panels: 'b.vr', 'skin:': 'a.skin' }), [['a.skin', 'a.vr', 'b.vr'], 'b.vr']);
});

test('插槽所属的面板：有选用记录时为记录中的面板，它停用时没有归属；没有记录时声明了该插槽的在用面板恰为一块才归属于它', () => {
  const loaded = [installed('a.kb', panel({ sidepage: {}, layout: {} })), installed('b.kb', panel({ sidepage: {} }))];
  const owners = (s: Partial<ComponentSettings>): Record<string, string> =>
    Object.fromEntries([...new Active(loaded, { ...EMPTY, ...s }).owners()].map(([slot, c]) => [slot, c.manifest.id]));
  assert.deepEqual(owners({}), { layout: 'a.kb' });
  assert.deepEqual(owners({ off: ['a.kb'] }), { sidepage: 'b.kb' });
  assert.deepEqual(owners({ chosen: { 'panel:sidepage': 'b.kb' } }), { layout: 'a.kb', sidepage: 'b.kb' });
  assert.deepEqual(owners({ chosen: { 'panel:sidepage': 'b.kb' }, off: ['b.kb'] }), { layout: 'a.kb' });
});

test('provider 设置项的值：选用记录中的组件，停用时仍为它；没有记录时为生效的提供者；没装的、不提供该服务的和组件自己不算', () => {
  const loaded = [
    installed('a.tts', service(['output', 'synth'], picking('synth'))),
    installed('a.synth', service(['synth'])), installed('b.synth', service(['synth'])), installed('a.other', service(['other'])),
  ];
  const value = (s: Partial<ComponentSettings>): unknown => {
    const a = new Active(loaded, { ...EMPTY, ...s });
    const m = a.get('a.tts')?.manifest ?? assert.fail();
    assert.deepEqual(a.configFor(m), a.listedConfig(m));
    return a.configFor(m)['provider'];
  };
  assert.equal(value({ chosen: { synth: 'b.synth' } }), 'b.synth');
  assert.equal(value({ chosen: { synth: 'b.synth' }, off: ['b.synth'] }), 'b.synth');
  assert.equal(value({}), '');
  assert.equal(value({ off: ['a.tts', 'a.synth'] }), 'b.synth');
  for (const id of ['a.tts', 'a.other', 'x.none']) assert.equal(value({ chosen: { synth: id } }), '', id);
});

test('可访问的远程服务：各组件清单 requires 里名字的并集，可选的也算；没装的组件不带来名字', () => {
  const loaded = [
    installed('a.keys', service(['keys'], { requires: { keyboard: {} } })),
    installed('a.side', part('sidepage', { requires: { panels: { optional: true }, keyboard: { optional: true } } })), installed('a.plain', part('sidepage')),
  ];
  const a = new Active(loaded, EMPTY);
  assert.deepEqual([a.remotesOf(['a.keys', 'a.side']), a.remotesOf(['a.plain', 'a.none']), a.remotesOf([])], [['keyboard', 'panels'], [], []]);
});

test('唯一的候选与选用项的登记：候选由一个变为多个时登记此前唯一的组件；未变多、已有记录、此前的组件已停用时返回原设置', () => {
  const loaded = [
    installed('a.synth', service(['synth'])), installed('b.synth', service(['synth'])),
    installed('a.skin', { skin: 'skin.css' }), installed('b.skin', { skin: 'skin.css' }),
    installed('a.kb', panel({ sidepage: {} })), installed('b.kb', panel({ sidepage: {} })),
  ];
  const s: ComponentSettings = { ...EMPTY, off: ['b.synth', 'b.skin', 'b.kb'] };
  const before = new Active(loaded, s).sole();
  assert.deepEqual(Object.fromEntries(before), { synth: 'a.synth', 'skin:': 'a.skin', 'panel:sidepage': 'a.kb' });
  // 有记录的键没有唯一的候选
  assert.deepEqual(Object.fromEntries(new Active(loaded, { ...s, chosen: Object.fromEntries(before) }).sole()), {});
  const all = kept(loaded, before, { ...s, off: [] });
  assert.deepEqual(all.chosen, Object.fromEntries(before));
  assert.deepEqual(used(loaded, all), ['a.kb', 'a.skin', 'a.synth', 'b.kb', 'b.synth']);
  assert.deepEqual(kept(loaded, before, { ...s, off: ['b.skin', 'b.kb'] }).chosen, { synth: 'a.synth' });
  const same = [s, { ...s, off: [], chosen: { synth: 'b.synth', 'skin:': 'b.skin', 'panel:sidepage': 'b.kb' } }, { ...s, off: ['a.synth', 'a.skin', 'a.kb'] }];
  for (const x of same) assert.equal(kept(loaded, before, x), x);
});

test('服务名、插槽名与对象的内置属性同名(constructor)：没有选用记录时按没有记录处理，未起名的插槽和数据没有名字', () => {
  const name = 'constructor';
  const loaded = [
    installed('a.main', service([name])), installed('b.main', service([name])), installed('a.use', service(['use'], { ...picking(name), requires: { [name]: {} } })),
    installed('a.kb', panel({ [name]: {} })), installed('a.side', part(name)),
    installed('a.data', { contributes: { [name]: {} }, requires: { [name]: {} } }),
  ];
  const s: ComponentSettings = { ...EMPTY, off: ['b.main'] };
  const a = new Active(loaded, s);
  const m = a.get('a.use')?.manifest ?? assert.fail();
  assert.deepEqual([a.servingId(name), a.selected(name, 'a.use'), a.configFor(m)], ['a.main', 'a.main', { provider: 'a.main' }]);
  assert.equal(a.sole().get(name), 'a.main');
  assert.deepEqual(kept(loaded, a.sole(), { ...s, off: [] }).chosen, { [name]: 'a.main' });
  assert.deepEqual(openDependencies({ ...s, off: ['a.main', 'b.main'], chosen: { [name]: 'a.main' } }, 'a.use', loaded).off, ['b.main']);
  const rows = componentRows(a, () => false, () => '');
  assert.deepEqual(rows.filter(r => r.of !== undefined).map(r => [r.id, r.form, r.of, r.label]), [['a.data', 'data', name, undefined], ['a.side', 'part', name, undefined]]);
  assert.deepEqual(rows.find(r => r.id === 'a.use')?.requires, [{ name, id: 'a.main', on: true }]);
});

test('全部提供者都用的服务名：没有选用记录，候选由一个变为多个时不登记；已有的记录移除，没有这样的记录时返回原设置', () => {
  const loaded = [
    installed('a.out', service(['notes'])), installed('b.out', service(['notes'])),
    installed('a.ime', service(['ime'], { requires: { notes: { every: true } } })),
  ];
  const before = new Active(loaded, { ...EMPTY, off: ['b.out'] }).sole();
  assert.deepEqual(Object.fromEntries(before), { ime: 'a.ime' });
  assert.equal(kept(loaded, new Map([...before, ['notes', 'a.out']]), EMPTY), EMPTY);
  assert.deepEqual(withoutEvery(loaded, { ...EMPTY, chosen: { notes: 'a.out', ime: 'a.ime' } }).chosen, { ime: 'a.ime' });
  assert.equal(withoutEvery(loaded, EMPTY), EMPTY);
});
