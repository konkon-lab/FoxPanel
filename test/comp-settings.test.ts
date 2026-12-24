import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPatch, parsePatch, readGroups, sortByOrder } from '../src/main/components/settings.ts';
import { groupsIn, heightOf, idsIn } from '../src/shared/groups.ts';
import type { ComponentPatch } from '../src/shared/public/components.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import { EMPTY } from './store-views.ts';

test('分组树：分组和组件可交错，分组 id 不重复，一个组件只算第一次出现的位置，不合格的分组连同成员舍弃', () => {
  const tree = readGroups([
    'a.1', { id: 'g', name: ' 甲 ', items: ['a.2', { id: 'h', name: '乙', items: ['a.3', 'a.1'] }, 'a.2', 7] },
    { id: 'g', name: '重复', items: ['a.4'] }, { id: 'k', name: '', items: ['a.5'] }, { id: 'm', name: '丙' }, 'a.3', null,
  ]);
  assert.deepEqual(tree, ['a.1', { id: 'g', name: '甲', items: ['a.2', { id: 'h', name: '乙', items: ['a.3'] }] }, { id: 'm', name: '丙', items: [] }]);
  assert.deepEqual(groupsIn(tree).map(g => g.id), ['g', 'h', 'm']);
  assert.deepEqual(idsIn(tree), ['a.1', 'a.2', 'a.3']);
  assert.deepEqual(readGroups({ id: 'g', name: '甲', items: [] }), []);
});

test('0.3 的分组：成员从 ids 读取，一个组件只算第一次出现的位置；写了 items 的分组不读 ids', () => {
  assert.deepEqual(readGroups([
    { id: 'g', name: '甲', ids: ['a.1', 'a.2', 7] }, { id: 'h', name: '乙', ids: ['a.2', 'a.3'] }, { id: 'k', name: '丙', items: [], ids: ['a.4'] },
  ]), [{ id: 'g', name: '甲', items: ['a.1', 'a.2'] }, { id: 'h', name: '乙', items: ['a.3'] }, { id: 'k', name: '丙', items: [] }]);
});

test('分组树最多 3 层：更深的分组不成层，成员并入上一层的原位置', () => {
  const nest = (id: string, items: unknown[]): unknown => ({ id, name: id, items });
  const tree = readGroups([nest('g1', ['a.1', nest('g2', [nest('g3', ['a.2', nest('g4', ['a.3', nest('g5', ['a.4'])]), 'a.5'])])])]);
  assert.deepEqual(tree, [nest('g1', ['a.1', nest('g2', [nest('g3', ['a.2', 'a.3', 'a.4', 'a.5'])])])]);
  const [top] = groupsIn(tree);
  assert.ok(top);
  assert.equal(heightOf(top), 3);
  // 不成层的分组不占 id
  assert.deepEqual(readGroups([nest('g1', [nest('g2', [nest('g3', [nest('x', [])])])]), nest('x', [])]).at(-1), nest('x', []));
});

test('改动收窄：合格的原样通过，多余字段予以舍弃；groups、market 的内容一起收窄', () => {
  const ok: ComponentPatch[] = [
    { kind: 'on', id: 'a.b', on: false },
    { kind: 'choose', key: 'skin:', id: 'a.b' },
    { kind: 'order', ids: ['a.b', 'c.d'] },
    { kind: 'configs', id: 'a.b', values: { n: 1, list: [1] } },
    { kind: 'devMode', on: true },
    { kind: 'market', market: { registry: 'https://example.com', scripts: true } },
    { kind: 'groups', groups: ['c.d', { id: 'g', name: '组', items: ['a.b', { id: 'h', name: '里', items: [] }] }] },
    { kind: 'fold', key: 'u:g', folded: true },
    { kind: 'name', id: 'a.b', name: '' },
    { kind: 'none', key: 'skin:' },
    { kind: 'none', key: 'slot:candidates' },
  ];
  for (const p of ok) assert.deepEqual(parsePatch(p), p);
  assert.deepEqual(parsePatch({ kind: 'on', id: 'a.b', on: true, extra: 1 }), { kind: 'on', id: 'a.b', on: true });
  assert.deepEqual(parsePatch({ kind: 'market', market: { registry: 'http://x', scripts: false, y: 1 } }), { kind: 'market', market: { registry: 'http://x', scripts: false } });
  assert.deepEqual(parsePatch({ kind: 'groups', groups: [{ id: 'BAD', name: 'x', items: [] }, 5] }), { kind: 'groups', groups: [] });
});

test('改动收窄：不是对象、kind 不认识、字段类型不对的都拒绝', () => {
  const bad: unknown[] = [
    undefined, null, 'on', [], {}, { kind: 'x' }, { kind: 'config', id: 'a.b', key: 'n', value: 1 },
    { kind: 'on', id: 'a.b' }, { kind: 'on', id: 'a.b', on: 1 }, { kind: 'on', id: 5, on: true },
    { kind: 'choose', id: 'a.b' }, { kind: 'choose', key: 'skin:' }, { kind: 'order', ids: 'a.b' }, { kind: 'order', ids: ['a.b', 1] },
    { kind: 'configs', id: 'a.b' }, { kind: 'configs', id: 'a.b', values: [1] },
    { kind: 'devMode', on: 1 }, { kind: 'devMode' },
    { kind: 'market' }, { kind: 'market', market: 'https://example.com' }, { kind: 'market', market: { registry: 'https://example.com' } },
    { kind: 'market', market: { registry: 'ftp://x', scripts: false } }, { kind: 'market', market: { registry: 'https://', scripts: false } },
    { kind: 'groups', groups: {} }, { kind: 'fold', key: {}, folded: true }, { kind: 'fold', key: 'u:g', folded: 'yes' },
    { kind: 'name', id: 'a.b' }, { kind: 'none', of: 'skin' }, { kind: 'none', key: 5 }, { kind: 'none' },
  ];
  for (const p of bad) assert.throws(() => parsePatch(p), /格式无效/, JSON.stringify(p));
});

test('归并改动：运行时遇到不认识的 kind 抛出异常，不返回 undefined', () => {
  // 没经 parsePatch 的输入
  const raw = JSON.parse('{"kind":"x"}') as ComponentPatch;
  assert.throws(() => applyPatch(EMPTY, raw, []), /无法识别的改动/);
});

test('按顺序排：顺序里重复的 id 按第一次出现的位置，没排进顺序的放最后按 id 排', () => {
  const item = (id: string): { manifest: Manifest } => ({ manifest: { id } as Manifest });
  const sorted = sortByOrder(['z.z', 'a.a', 'b.b', 'c.c'].map(item), ['c.c', 'b.b', 'c.c', 'x.x']);
  assert.deepEqual(sorted.map(x => x.manifest.id), ['c.c', 'b.b', 'a.a', 'z.z']);
});
