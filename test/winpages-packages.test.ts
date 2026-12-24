import test from 'node:test';
import assert from 'node:assert/strict';
import { npmOps, removed, removedFolders } from './window-a-stub.ts';
import type { ComponentRow, MarketVersion, PackInfo, UnusableInstalled } from '@konkon-lab/foxpanel-sdk';

const { applyChange, changeTo, entriesOf, isLatest, REMOVE, targetValues, updateOf, valueOf } = await import('../components/window-packages/src/targets.ts');

// 仓库里的各版本，均能用于当前程序
const fits = (...list: string[]): MarketVersion[] => list.map(version => ({ version, reason: null }));
const values = (...args: Parameters<typeof targetValues>): string[] => targetValues(...args).map(v => v.value);

test('依赖管理：目标版本是当前版本或仓库里的各版本，最后能选移除', () => {
  const versions = { 'foxpanel-component-demo': fits('1.2.0', '1.1.0', '1.0.0') };
  assert.deepEqual(values({ ids: ['someone.demo'], npm: 'foxpanel-component-demo', version: '1.1.0' }, versions), ['1.2.0', '1.1.0', '1.0.0', REMOVE]);
  assert.deepEqual(values({ ids: ['someone.other'], npm: 'foxpanel-component-other', version: '0.3.0' }, versions), ['0.3.0', REMOVE]);
  assert.deepEqual(values({ ids: ['yanuo.osc'], version: '1.0.0' }, versions), ['1.0.0', REMOVE]);
});

test('依赖管理：仓库里的最新版本比装着的新才算可更新，装着的更新或相同时不提供更新', () => {
  const versions = { pkg: fits('1.2.0', '1.1.0') };
  assert.equal(updateOf({ npm: 'pkg', version: '1.1.0' }, versions), '1.2.0');
  assert.equal(updateOf({ npm: 'pkg', version: '1.2.0-beta.1' }, versions), '1.2.0');
  assert.equal(updateOf({ npm: 'pkg', version: '1.2.0' }, versions), null);
  assert.equal(updateOf({ npm: 'pkg', version: '1.3.0' }, versions), null);
  assert.equal(updateOf({ npm: 'other', version: '1.0.0' }, versions), null);
  assert.equal(updateOf({ version: '1.0.0' }, versions), null);
  assert.deepEqual(['1.1.0', '1.2.0', '1.3.0'].map(version => isLatest({ npm: 'pkg', version }, versions)), [false, true, true]);
  assert.equal(isLatest({ npm: 'other', version: '1.0.0' }, versions), false);
});

test('依赖管理：不能用于当前程序的版本列出而不能选，更新到最新的适用版本；没有适用的更新版本时不提供更新，也不标为最新', () => {
  const reason = { kind: 'appOld', needs: '0.6.0' } as const;
  const versions = { pkg: [{ version: '2.0.0', reason }, ...fits('1.2.0', '1.1.0')] };
  assert.equal(updateOf({ npm: 'pkg', version: '1.1.0' }, versions), '1.2.0');
  assert.deepEqual([updateOf({ npm: 'pkg', version: '1.2.0' }, versions), isLatest({ npm: 'pkg', version: '1.2.0' }, versions)], [null, false]);
  assert.deepEqual(targetValues({ ids: ['a.b'], npm: 'pkg', version: '1.1.0' }, versions), [
    { value: '2.0.0', reason }, { value: '1.2.0', reason: null }, { value: '1.1.0', reason: null }, { value: REMOVE, reason: null },
  ]);
  // 装着的版本始终能选
  assert.deepEqual(targetValues({ ids: ['a.b'], npm: 'pkg', version: '2.0.0' }, versions)[0], { value: '2.0.0', reason: null });
});

test('依赖管理：保护名单里的组件(外壳、组件管理)没有移除', () => {
  for (const id of ['yanuo.window-shell', 'yanuo.window-components']) {
    assert.deepEqual(values({ ids: [id], version: '1.0.0' }, {}), ['1.0.0']);
    assert.deepEqual(values({ ids: [id], npm: 'pkg', version: '1.0.0' }, { pkg: fits('2.0.0', '1.0.0') }), ['2.0.0', '1.0.0']);
    // 组合包里有一个受保护的组件时整个包没有移除
    assert.deepEqual(values({ ids: ['someone.a', id], npm: 'pkg', version: '1.0.0' }, {}), ['1.0.0']);
  }
});

test('依赖管理：一个组合包的全部组件合成一行，排在它第一个组件的位置，组件按包里的顺序', () => {
  const row = (id: string, more: Partial<ComponentRow> = {}): ComponentRow => ({ id, version: '1.0.0', dev: false, ...more }) as ComponentRow;
  const pack: PackInfo = { name: 'foxpanel-pack-demo', title: '演示包', version: '2.1.0', main: 'p.main', ids: ['p.main', 'p.tts', 'p.asr'], lead: 'p.main' };
  const rows = [
    row('a.one', { npm: 'foxpanel-component-one' }),
    row('p.asr', { npm: pack.name, pack: pack.name, version: '2.1.0' }),
    row('b.dev', { dev: true }),
    row('p.main', { npm: pack.name, pack: pack.name, version: '2.1.0' }),
    row('p.tts', { npm: pack.name, pack: pack.name, version: '2.1.0' }),
    row('c.stray', { pack: 'gone-pack' }),
  ];
  const entries = entriesOf(rows, [pack], []);
  assert.deepEqual(entries.map(e => [e.key, e.ids, e.version, e.npm, e.dev, e.pack?.name]), [
    ['a.one', ['a.one'], '1.0.0', 'foxpanel-component-one', false, undefined],
    ['p:foxpanel-pack-demo', ['p.main', 'p.tts', 'p.asr'], '2.1.0', pack.name, false, pack.name],
    ['b.dev', ['b.dev'], '1.0.0', undefined, true, undefined],
    ['c.stray', ['c.stray'], '1.0.0', undefined, false, undefined],
  ]);
  const packed = entries[1];
  assert.ok(packed);
  assert.deepEqual(packed.rows.map(r => r.id), packed.ids);
  assert.deepEqual(values(packed, { [pack.name]: fits('2.2.0', '2.1.0') }), ['2.2.0', '2.1.0', REMOVE]);
});

test('依赖管理：不能使用的包各占一行，能更换为适用的版本，按文件夹移除', async () => {
  const bad = (folder: string, more: Partial<UnusableInstalled> = {}): UnusableInstalled => ({
    name: '坏的', version: '1.0.0', ids: ['x.a', 'x.b'], reason: { kind: 'appNew', range: '^0.4.0' }, folder, dev: false, ...more,
  });
  const usable = { id: 'a.one', version: '1.0.0', dev: false, npm: 'foxpanel-component-one' } as ComponentRow;
  const [one, npm, zip, dev] = entriesOf([usable], [], [bad('C:/data/pkg', { npm: 'pkg' }), bad('C:/data/x.a', { ids: ['x.a'], version: null }), bad('C:/work', { dev: true })]);
  assert.ok(one && npm && zip && dev);
  assert.deepEqual([npm, zip, dev].map(e => [e.key, e.ids, e.version, e.npm, e.dev, e.rows]), [
    ['C:/data/pkg', ['x.a', 'x.b'], '1.0.0', 'pkg', false, []],
    ['C:/data/x.a', ['x.a'], null, undefined, false, []],
    ['C:/work', ['x.a', 'x.b'], '1.0.0', undefined, true, []],
  ]);

  const reason = { kind: 'appOld', needs: '0.6.0' } as const;
  const versions = { pkg: [{ version: '2.0.0', reason }, ...fits('1.2.0')] };
  assert.equal(updateOf(npm, versions), '1.2.0');
  // 装着的比适用的版本新、版本无法读取：均能更换；与适用的版本相同时不能
  assert.equal(updateOf({ ...npm, version: '2.0.0' }, versions), '1.2.0');
  assert.equal(updateOf({ ...npm, version: null }, versions), '1.2.0');
  assert.equal(updateOf({ ...npm, version: '1.2.0' }, versions), null);
  assert.equal(updateOf(zip, versions), null);
  assert.equal(isLatest({ npm: 'pkg', version: null }, versions), false);
  assert.deepEqual(values(zip, versions), [REMOVE]);
  assert.deepEqual(values({ ...npm, version: null }, versions), ['2.0.0', '1.2.0', REMOVE]);

  const changes = [changeTo(npm, '1.2.0'), changeTo(npm, REMOVE), changeTo(one, REMOVE)];
  assert.deepEqual(changes, [{ kind: 'version', npm: 'pkg', version: '1.2.0' }, { kind: 'removeFolder', folder: 'C:/data/pkg' }, { kind: 'remove', id: 'a.one' }]);
  assert.deepEqual(changes.map(c => c && valueOf(c)), ['1.2.0', REMOVE, REMOVE]);
  for (const c of changes) if (c) await applyChange(c);
  assert.deepEqual([npmOps, removedFolders, removed], [[{ op: 'add', name: 'pkg', version: '1.2.0' }], ['C:/data/pkg'], ['a.one']]);
  // 选中当前版本：没有更改
  assert.deepEqual([changeTo(npm, '1.0.0'), changeTo(one, '1.0.0')], [null, null]);
});
