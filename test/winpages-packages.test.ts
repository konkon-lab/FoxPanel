import test from 'node:test';
import assert from 'node:assert/strict';
import './window-a-stub.ts';
import type { ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';

const { entriesOf, REMOVE, targetValues, updateOf } = await import('../components/window-packages/src/targets.ts');

test('依赖管理：目标版本是当前版本或仓库里的各版本，最后能选移除', () => {
  const versions = { 'foxpanel-component-demo': ['1.2.0', '1.1.0', '1.0.0'] };
  assert.deepEqual(targetValues({ ids: ['someone.demo'], npm: 'foxpanel-component-demo', version: '1.1.0' }, versions), ['1.2.0', '1.1.0', '1.0.0', REMOVE]);
  assert.deepEqual(targetValues({ ids: ['someone.other'], npm: 'foxpanel-component-other', version: '0.3.0' }, versions), ['0.3.0', REMOVE]);
  assert.deepEqual(targetValues({ ids: ['yanuo.osc'], version: '1.0.0' }, versions), ['1.0.0', REMOVE]);
});

test('依赖管理：仓库里的最新版本比装着的新才算可更新，装着的更新或相同时不提供更新', () => {
  const versions = { pkg: ['1.2.0', '1.1.0'] };
  assert.equal(updateOf({ npm: 'pkg', version: '1.1.0' }, versions), '1.2.0');
  assert.equal(updateOf({ npm: 'pkg', version: '1.2.0-beta.1' }, versions), '1.2.0');
  assert.equal(updateOf({ npm: 'pkg', version: '1.2.0' }, versions), null);
  assert.equal(updateOf({ npm: 'pkg', version: '1.3.0' }, versions), null);
  assert.equal(updateOf({ npm: 'other', version: '1.0.0' }, versions), null);
  assert.equal(updateOf({ version: '1.0.0' }, versions), null);
});

test('依赖管理：保护名单里的组件(外壳、组件管理)没有移除', () => {
  for (const id of ['yanuo.window-shell', 'yanuo.window-components']) {
    assert.deepEqual(targetValues({ ids: [id], version: '1.0.0' }, {}), ['1.0.0']);
    assert.deepEqual(targetValues({ ids: [id], npm: 'pkg', version: '1.0.0' }, { pkg: ['2.0.0', '1.0.0'] }), ['2.0.0', '1.0.0']);
    // 组合包里有一个受保护的组件时整个包没有移除
    assert.deepEqual(targetValues({ ids: ['someone.a', id], npm: 'pkg', version: '1.0.0' }, {}), ['1.0.0']);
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
  const entries = entriesOf(rows, [pack]);
  assert.deepEqual(entries.map(e => [e.key, e.ids, e.version, e.npm, e.dev, e.pack?.name]), [
    ['a.one', ['a.one'], '1.0.0', 'foxpanel-component-one', false, undefined],
    ['p:foxpanel-pack-demo', ['p.main', 'p.tts', 'p.asr'], '2.1.0', pack.name, false, pack.name],
    ['b.dev', ['b.dev'], '1.0.0', undefined, true, undefined],
    ['c.stray', ['c.stray'], '1.0.0', undefined, false, undefined],
  ]);
  const packed = entries[1];
  assert.ok(packed);
  assert.deepEqual(packed.rows.map(r => r.id), packed.ids);
  assert.deepEqual(targetValues(packed, { [pack.name]: ['2.2.0', '2.1.0'] }), ['2.2.0', '2.1.0', REMOVE]);
});
