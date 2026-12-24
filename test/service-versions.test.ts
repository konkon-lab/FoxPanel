import test from 'node:test';
import assert from 'node:assert/strict';
import { Active, kept } from '../src/main/components/active.ts';
import type { Installed } from '../src/main/components/package.ts';
import { componentRows } from '../src/main/components/rows.ts';
import type { ComponentSettings, ServiceMismatch } from '../src/shared/public/components.ts';
import { EMPTY, installed } from './store-views.ts';

// 服务的版本要求：使用方的清单写接受的范围，对照生效的提供者声明的版本，不符时使用方不加载并给出原因。
// 组件在内存里，由清单直接得出，不读磁盘。

// 提供的服务：服务名 → 版本，null 为没有声明版本
const offers = (provides: Record<string, string | null>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(provides).map(([name, version]) => [name, version === null ? {} : { version }]));
// 一个主进程组件：提供 provides，requires 照写进清单
const comp = (id: string, provides: Record<string, string | null>, requires: Record<string, unknown> = {}, more: Record<string, unknown> = {}): Installed =>
  installed(id, { main: 'main.js', provides: offers(provides), requires, ...more });
// 使用方：要 lyrics 服务，接受的范围是 range
const user = (range: string, optional = false): Installed =>
  comp('b.karaoke', { karaoke: null }, { lyrics: { version: range, ...(optional ? { optional: true } : {}) } });

const settings = (s: Partial<ComponentSettings> = {}): ComponentSettings => ({ ...EMPTY, ...s });
const idsOf = (list: readonly Installed[]): string[] => list.map(c => c.manifest.id);
// 在用的组件，和因服务版本不符而不加载的组件(id → 原因)
function judged(loaded: readonly Installed[], s: Partial<ComponentSettings> = {}): { used: string[]; mismatches: Record<string, ServiceMismatch[]> } {
  const a = new Active(loaded, settings(s));
  return {
    used: idsOf(a.list).sort(),
    mismatches: Object.fromEntries(loaded.flatMap(c => (a.mismatches(c.manifest.id).length ? [[c.manifest.id, a.mismatches(c.manifest.id)]] : []))),
  };
}
// list 的全部排列
function orders<T>(list: readonly T[]): T[][] {
  return list.length < 2 ? [[...list]] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [x, ...rest]));
}

test('一个提供者：版本在范围内时加载；太旧、太新、没有声明版本时使用方不加载，原因写明服务名、提供者、范围和版本；提供者仍在用', () => {
  const range = '^1.2.0';
  const cases: [version: string | null, reason: ServiceMismatch['reason'] | null][] = [
    ['1.2.0', null], ['1.9.3', null],
    ['1.1.0', { kind: 'old', version: '1.1.0', needs: '1.2.0' }], ['1.2.0-beta.1', { kind: 'old', version: '1.2.0-beta.1', needs: '1.2.0' }],
    ['2.0.0', { kind: 'new', version: '2.0.0' }], [null, { kind: 'unversioned' }],
  ];
  for (const [version, reason] of cases) {
    const expected = reason
      ? { used: ['a.lyrics'], mismatches: { 'b.karaoke': [{ service: 'lyrics', provider: 'a.lyrics', reason, range, optional: false, other: null }] } }
      : { used: ['a.lyrics', 'b.karaoke'], mismatches: {} };
    assert.deepEqual(judged([comp('a.lyrics', { lyrics: version }), user(range)]), expected, String(version));
  }
  // 范围有几段、版本在两段之间：按太新算
  assert.deepEqual(judged([comp('a.lyrics', { lyrics: '2.1.0' }), user('^1.2.0 || ^3.0.0')]).mismatches['b.karaoke']?.map(x => x.reason), [{ kind: 'new', version: '2.1.0' }]);
});

test('使用方没有写范围：不看提供者的版本；没有提供者、使用方关着时没有原因', () => {
  const plain = comp('b.karaoke', { karaoke: null }, { lyrics: {} });
  for (const version of ['0.1.0', '9.0.0', null]) assert.deepEqual(judged([comp('a.lyrics', { lyrics: version }), plain]), { used: ['a.lyrics', 'b.karaoke'], mismatches: {} });
  const loaded = [comp('a.lyrics', { lyrics: '1.0.0' }), user('^1.2.0')];
  assert.deepEqual(judged(loaded, { off: ['a.lyrics'] }), { used: [], mismatches: {} });
  assert.deepEqual(judged(loaded, { off: ['b.karaoke'] }), { used: ['a.lyrics'], mismatches: {} });
  assert.deepEqual(judged([user('^1.2.0')]), { used: [], mismatches: {} });
});

test('可选的服务：提供者的版本不符时同样不加载，原因里写明是可选的；没有提供者、提供者关着时加载', () => {
  const loaded = [comp('a.lyrics', { lyrics: '1.0.0' }), user('^1.2.0', true)];
  assert.deepEqual(judged(loaded), {
    used: ['a.lyrics'],
    mismatches: { 'b.karaoke': [{ service: 'lyrics', provider: 'a.lyrics', reason: { kind: 'old', version: '1.0.0', needs: '1.2.0' }, range: '^1.2.0', optional: true, other: null }] },
  });
  assert.deepEqual(judged(loaded, { off: ['a.lyrics'] }), { used: ['b.karaoke'], mismatches: {} });
  assert.deepEqual(judged([user('^1.2.0', true)]), { used: ['b.karaoke'], mismatches: {} });
});

test('几个提供者：有选用记录时对照记录中的组件，它不符时不改用版本相符的另一个；没有记录时不判断；仅剩一个在用时对照它', () => {
  const loaded = [comp('a.old', { lyrics: '1.0.0' }), comp('a.right', { lyrics: '1.3.0' }), user('^1.2.0')];
  const all = ['a.old', 'a.right', 'b.karaoke'];
  assert.deepEqual(judged(loaded, { chosen: { lyrics: 'a.right' } }), { used: all, mismatches: {} });
  const old = judged(loaded, { chosen: { lyrics: 'a.old' } });
  assert.deepEqual([old.used, old.mismatches['b.karaoke']?.map(x => [x.provider, x.other])], [['a.old', 'a.right'], [['a.old', { id: 'a.right', version: '1.3.0' }]]]);
  // 没有选用记录：没有生效的提供者，使用方加载，等待选用
  assert.deepEqual(judged(loaded), { used: all, mismatches: {} });
  assert.deepEqual(judged(loaded, { off: ['a.old'] }), { used: ['a.right', 'b.karaoke'], mismatches: {} });
  assert.deepEqual(judged(loaded, { off: ['a.right'] }).used, ['a.old']);
  // 记录中的组件关着：没有生效的提供者
  assert.deepEqual(judged(loaded, { chosen: { lyrics: 'a.old' }, off: ['a.old'] }), { used: ['a.right', 'b.karaoke'], mismatches: {} });
});

test('可改用的提供者：装着的、版本在范围内的另一个，停用的也算，按组件顺序取第一个；使用方自己和自己要的服务版本不符的不算', () => {
  const other = (more: readonly Installed[], s: Partial<ComponentSettings> = {}): unknown =>
    judged([comp('a.old', { lyrics: '1.0.0' }), user('^1.2.0'), ...more], { chosen: { lyrics: 'a.old' }, ...s }).mismatches['b.karaoke']?.map(x => x.other);
  const two = [comp('c.one', { lyrics: '1.2.0' }), comp('c.two', { lyrics: '1.4.0' })];
  assert.deepEqual(other(two), [{ id: 'c.one', version: '1.2.0' }]);
  assert.deepEqual(other(two, { groups: ['c.two', 'c.one'], off: ['c.two'] }), [{ id: 'c.two', version: '1.4.0' }]);
  assert.deepEqual(other([comp('c.new', { lyrics: '2.0.0' }), comp('c.plain', { lyrics: null }), comp('c.none', { other: '1.2.0' })]), [null]);
  assert.deepEqual(other([comp('c.broken', { lyrics: '1.2.0' }, { base: { version: '^2.0.0' } }), comp('c.base', { base: '1.0.0' })]), [null]);
  // 使用方自己也提供这个服务
  const self = judged([comp('a.old', { lyrics: '1.0.0' }), comp('b.both', { lyrics: '1.2.0' }, { lyrics: { version: '^1.2.0' } })], { chosen: { lyrics: 'a.old' } });
  assert.deepEqual(self.mismatches['b.both']?.map(x => x.other), [null]);
});

test('只在这次运行加载的提供者：直接生效，按它的版本判断，没有可改用的提供者', () => {
  const dev: Installed = { ...comp('dev.lyrics', { lyrics: '1.0.0' }), source: { kind: 'session' } };
  const r = judged([comp('a.right', { lyrics: '1.3.0' }), dev, user('^1.2.0')], { chosen: { lyrics: 'a.right' } });
  assert.deepEqual([r.used, r.mismatches['b.karaoke']?.map(x => [x.provider, x.other])], [['a.right', 'dev.lyrics'], [['dev.lyrics', null]]]);
});

test('逐层：提供者因版本不符不加载时，必需它的组件同样不加载，只有版本不符的组件带原因；几个服务都不符时各给一条', () => {
  const loaded = [
    comp('a.base', { base: '1.0.0', text: null }), comp('b.mid', { mid: '1.0.0' }, { base: { version: '^2.0.0' }, text: { version: '^1.0.0' } }),
    comp('c.top', { top: null }, { mid: {} }), comp('d.side', { side: null }, { mid: { optional: true, version: '^2.0.0' } }),
  ];
  const { used, mismatches } = judged(loaded);
  // 可选要 mid 的组件与 mid 的提供者在同一轮里判断
  assert.deepEqual(used, ['a.base']);
  assert.deepEqual(Object.entries(mismatches).map(([id, list]) => [id, list.map(x => [x.service, x.reason.kind])]), [
    ['b.mid', [['base', 'old'], ['text', 'unversioned']]], ['d.side', [['mid', 'old']]],
  ]);
});

test('一个提供者因版本不符不加载后，同名的提供者仅剩一个：使用方对照剩下的一个判断', () => {
  const loaded = [
    comp('a.base', { base: '1.0.0' }), comp('a.lyrics', { lyrics: '1.0.0' }), comp('c.lyrics', { lyrics: '1.3.0' }, { base: { version: '^2.0.0' } }), user('^1.2.0'),
  ];
  const { used, mismatches } = judged(loaded);
  assert.deepEqual(used, ['a.base', 'a.lyrics']);
  assert.deepEqual(mismatches['b.karaoke']?.map(x => [x.provider, x.other]), [['a.lyrics', null]]);
});

test('互相依赖成环：结果和原因与组件的先后无关', () => {
  const cycles: [loaded: Installed[], used: string[], reasons: Record<string, string[]>][] = [
    // 两个互相必需：一方不符时两方都不加载，只有不符的一方带原因
    [[comp('a.x', { x: '1.0.0' }, { y: { version: '^1.0.0' } }), comp('b.y', { y: '1.0.0' }, { x: { version: '^2.0.0' } })], [], { 'b.y': ['x'] }],
    // 两方都不符，必需和可选各一
    [[comp('a.x', { x: '1.0.0' }, { y: { version: '^2.0.0' } }), comp('b.y', { y: '1.0.0' }, { x: { version: '^2.0.0', optional: true } })], [], { 'a.x': ['y'], 'b.y': ['x'] }],
    // 互相可选、一方不符：另一方加载
    [[comp('a.x', { x: '1.0.0' }, { y: { optional: true } }), comp('b.y', { y: '1.0.0' }, { x: { version: '^2.0.0', optional: true } })], ['a.x'], { 'b.y': ['x'] }],
    // 三个成环，另有环外的使用方和同名的提供者
    [[
      comp('a.x', { x: '1.0.0' }, { y: { version: '^1.0.0' } }), comp('b.y', { y: '1.0.0' }, { z: { version: '^1.0.0' } }), comp('c.z', { z: '1.0.0' }, { x: { version: '~1.1.0' } }),
      comp('d.z', { z: '1.5.0' }), comp('e.user', { user: null }, { y: {}, z: { version: '^1.5.0' } }),
    ], ['a.x', 'b.y', 'd.z', 'e.user'], { 'c.z': ['x'] }],
  ];
  for (const [loaded, used, reasons] of cycles) {
    const all = orders(loaded);
    // 装着的先后和分组树里的先后都换
    for (const list of all) {
      for (const groups of [idsOf(list), idsOf(list).reverse(), []]) {
        const r = judged(list, { groups });
        assert.deepEqual(r.used, used, groups.join());
        assert.deepEqual(Object.fromEntries(Object.entries(r.mismatches).sort(([a], [b]) => a.localeCompare(b)).map(([id, x]) => [id, x.map(y => y.service)])), reasons, groups.join());
      }
    }
  }
});

test('全部提供者都用的服务名：别的组件给它写了范围时不判断', () => {
  const loaded = [comp('a.out', { notes: '1.0.0' }), comp('b.ime', { ime: null }, { notes: { every: true } }), comp('c.user', { user: null }, { notes: { version: '^2.0.0' } })];
  assert.deepEqual(judged(loaded), { used: ['a.out', 'b.ime', 'c.user'], mismatches: {} });
});

test('只用一个的同类组件：版本不符的皮肤不算候选，唯一能用的皮肤在用；另一个的版本相符后，登记此前在用的皮肤', () => {
  const paint = (version: string): Installed => comp('a.paint', { paint: version });
  const skins = [installed('a.skin', { skin: 'skin.css' }), installed('b.skin', { skin: 'skin.css', requires: { paint: { version: '^2.0.0' } } })];
  const before = new Active([paint('1.0.0'), ...skins], EMPTY);
  assert.deepEqual([idsOf(before.list), before.mismatches('b.skin').length, before.sole().get('skin:')], [['a.paint', 'a.skin'], 1, 'a.skin']);
  const updated = [paint('2.0.0'), ...skins];
  assert.deepEqual(judged(updated), { used: ['a.paint'], mismatches: {} });
  const s = kept(updated, before.sole(), EMPTY);
  assert.deepEqual([s.chosen, judged(updated, s).used], [{ 'skin:': 'a.skin' }, ['a.paint', 'a.skin']]);
  // 没有选用的皮肤不判断版本
  assert.deepEqual(judged([paint('1.0.0'), ...skins], { chosen: { 'skin:': 'a.skin' } }), { used: ['a.paint', 'a.skin'], mismatches: {} });
});

test('服务名与对象的内置属性同名时按清单里写的判断', () => {
  const needs = comp('b.user', { user: null }, { constructor: { version: '^1.0.0' } });
  assert.deepEqual(judged([needs, comp('a.none', { other: '1.0.0' })]), { used: ['a.none'], mismatches: {} });
});

test('组件管理的列表：版本不符的组件在 mismatches 里写明原因，开关仍为开、不在用；其他组件的为空', () => {
  const rows = componentRows(new Active([comp('a.old', { lyrics: '1.0.0' }), comp('a.right', { lyrics: '1.3.0' }), user('^1.2.0')], settings({ chosen: { lyrics: 'a.old' } })), () => false, () => '');
  const row = rows.find(r => r.id === 'b.karaoke') ?? assert.fail('b.karaoke');
  assert.deepEqual([row.on, row.active, row.requires], [true, false, [{ name: 'lyrics', id: 'a.old', on: true }]]);
  assert.deepEqual(row.mismatches, [{
    service: 'lyrics', provider: 'a.old', reason: { kind: 'old', version: '1.0.0', needs: '1.2.0' }, range: '^1.2.0', optional: false, other: { id: 'a.right', version: '1.3.0' },
  }]);
  assert.deepEqual(rows.filter(r => r.mismatches.length).map(r => r.id), ['b.karaoke']);
  assert.deepEqual(rows.map(r => r.provides), [
    [{ name: 'lyrics', serving: true, rivals: 1 }], [{ name: 'lyrics', serving: false, rivals: 1 }], [{ name: 'karaoke', serving: false, rivals: 0 }],
  ]);
});
