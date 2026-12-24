import test from 'node:test';
import assert from 'node:assert/strict';
import { packMembers, parsePack, type MemberSource, type PackManifest } from '../src/shared/pack.ts';
import { isPackageName, isPackName, packSummaryOf, parsePackSummary, parseSummary } from '../src/shared/market.ts';

const errorsOf = (raw: unknown): string[] => {
  const r = parsePack(raw);
  return r.ok ? [] : r.errors;
};

test('pack.json：必填项仅为 name、version、components，保留已填写的可选字段', () => {
  assert.deepEqual(parsePack({ name: 'DeepSeek', version: '1.0.0', components: ['core'] }),
    { ok: true, pack: { name: 'DeepSeek', version: '1.0.0', components: ['core'] } });
  const full = {
    name: { 'zh-Hans': '百炼', en: 'Bailian' }, description: { 'zh-Hans': '说明' }, version: '0.3.0-beta.1',
    author: 'a', license: 'MIT', components: ['core', 'tts', 'asr.v2'], main: 'core',
  };
  assert.deepEqual(parsePack(full), { ok: true, pack: full });
});

test('pack.json：每一种不合格各报一条', () => {
  const base = { name: 'x', version: '1.0.0', components: ['a', 'b'] };
  assert.deepEqual(errorsOf(null), ['pack.json 不是对象']);
  assert.deepEqual(errorsOf([]), ['pack.json 不是对象']);
  assert.deepEqual(errorsOf({ ...base, id: 'a.b' }), ['未知字段 id']);
  assert.deepEqual(errorsOf({ ...base, name: undefined }), ['name 缺失或格式无效']);
  assert.deepEqual(errorsOf({ ...base, name: '' }), ['name 缺失或格式无效']);
  assert.deepEqual(errorsOf({ ...base, name: { xx: 'x' } }), ['name 缺失或格式无效']);
  assert.deepEqual(errorsOf({ ...base, description: 5 }), ['description 格式无效']);
  for (const version of [undefined, '1.0', 'v1.0.0', 1]) assert.deepEqual(errorsOf({ ...base, version }), ['version 应为 x.y.z 格式'], String(version));
  assert.deepEqual(errorsOf({ ...base, author: '' }), ['author 格式无效']);
  assert.deepEqual(errorsOf({ ...base, license: 5 }), ['license 格式无效']);
  for (const components of [undefined, [], 'a', { a: 1 }]) assert.deepEqual(errorsOf({ ...base, components }), ['components 应为非空数组'], JSON.stringify(components));
  for (const folder of ['a/b', 'a\\b', '..', '.', '.hidden', '', 'a b', 5, null]) {
    assert.deepEqual(errorsOf({ ...base, components: ['a', folder] }), [`components 里的 ${JSON.stringify(folder)} 不是文件夹名`]);
  }
  assert.deepEqual(errorsOf({ ...base, components: ['a', 'b', 'a'] }), ['components 里的 a 重复']);
  assert.deepEqual(errorsOf({ ...base, components: ['tts', 'TTS'] }), ['components 里的 TTS 重复']);
  assert.deepEqual(errorsOf({ ...base, main: 'c' }), ['main 应为 components 中的一项']);
  assert.deepEqual(errorsOf({ ...base, main: 5 }), ['main 应为 components 中的一项']);
  assert.deepEqual(errorsOf({ version: 'x', components: [], extra: 1 }),
    ['未知字段 extra', 'name 缺失或格式无效', 'version 应为 x.y.z 格式', 'components 应为非空数组']);
});

const manifest = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ id, name: id, version: '1.2.0', author: 'a', license: 'MIT', main: 'main.js', provides: { x: {} }, ...more });
const PACK: PackManifest = { name: 'P', version: '1.2.0', components: ['core', 'tts', 'mt'], main: 'core' };
const reader = (files: Record<string, unknown>, nested: string[] = []) => (folder: string): MemberSource =>
  ({ manifest: files[folder], nested: nested.includes(folder) });
const FILES = { core: manifest('a.core'), tts: manifest('a.tts'), mt: manifest('a.mt') };
const memberErrors = (pack: PackManifest, read: (folder: string) => MemberSource): string[] => {
  const r = packMembers(pack, read);
  return r.ok ? [] : r.errors;
};

test('包里的组件：都合格时按 pack.json 的顺序给出，main 换成主组件的 id', () => {
  const r = packMembers(PACK, reader(FILES));
  assert.ok(r.ok);
  assert.deepEqual(r.members.map(m => [m.folder, m.manifest.id]), [['core', 'a.core'], ['tts', 'a.tts'], ['mt', 'a.mt']]);
  assert.equal(r.main, 'a.core');
  const plain = packMembers({ name: 'P', version: '1.2.0', components: ['mt', 'tts'] }, reader(FILES));
  assert.ok(plain.ok);
  assert.deepEqual(plain.members.map(m => m.manifest.id), ['a.mt', 'a.tts']);
  assert.equal(plain.main, null);
});

test('包里的组件：任一不合格整包不合格', () => {
  assert.deepEqual(memberErrors(PACK, reader({ ...FILES, tts: undefined })), ['tts：缺少 component.json']);
  assert.deepEqual(memberErrors(PACK, reader({ ...FILES, tts: manifest('bad') })), ['tts：id 应为「作者.名字」格式，仅可使用小写字母、数字和 -']);
  assert.deepEqual(memberErrors(PACK, reader({ ...FILES, tts: 'x' })), ['tts：component.json 不是对象']);
  assert.deepEqual(memberErrors(PACK, reader({ ...FILES, mt: manifest('a.mt', { version: '1.2.1' }) })), ['mt：version 1.2.1 与包版本 1.2.0 不一致']);
  assert.deepEqual(memberErrors(PACK, reader({ ...FILES, mt: manifest('a.core') })), ['mt：id a.core 和 core 重复']);
  assert.deepEqual(memberErrors(PACK, reader({ ...FILES, tts: manifest('a.tts', { sdk: '^0.5.0' }) })), ['tts：sdk 应写在 pack.json 中']);
  assert.deepEqual(memberErrors(PACK, reader(FILES, ['tts'])), ['tts：组合包里不能再有组合包']);
  assert.deepEqual(memberErrors(PACK, reader({ core: manifest('a.core', { version: '2.0.0' }) }, ['mt'])),
    ['core：version 2.0.0 与包版本 1.2.0 不一致', 'tts：缺少 component.json', 'mt：组合包里不能再有组合包', 'mt：缺少 component.json']);
});

test('包名：组合包以 foxpanel-pack- 开头，可带作用域；统一判断同时接受组件包和组合包', () => {
  for (const name of ['foxpanel-pack-deepseek', '@konkon-lab/foxpanel-pack-bailian']) {
    assert.ok(isPackName(name), name);
    assert.ok(isPackageName(name), name);
  }
  for (const name of ['foxpanel-component-hello', '@yanuo/foxpanel-component-hello']) {
    assert.ok(!isPackName(name), name);
    assert.ok(isPackageName(name), name);
  }
  for (const name of ['hello', 'foxpanel-pack-', 'foxpanel-pack', '../foxpanel-pack-x', '@a/b/foxpanel-pack-x', 'Foxpanel-pack-x', 'x-foxpanel-pack-y', 5, undefined]) {
    assert.ok(!isPackName(name), String(name));
    assert.ok(!isPackageName(name), String(name));
  }
});

test('组合包的 foxpanel 字段由 pack.json 和各组件的清单生成，读取结果与原值一致', () => {
  const r = packMembers({ ...PACK, description: { 'zh-Hans': '说明' } }, reader({ ...FILES, core: manifest('a.core', { main: undefined, provides: undefined, skin: 'skin.css' }) }));
  assert.ok(r.ok);
  const summary = packSummaryOf({ ...PACK, description: { 'zh-Hans': '说明' } }, r.members, new Set(['a.tts', 'a.mt']));
  assert.deepEqual(summary, {
    pack: { name: 'P', description: { 'zh-Hans': '说明' }, main: 'a.core' },
    components: [
      { id: 'a.core', form: 'skin', name: 'a.core', code: false },
      { id: 'a.tts', form: 'service', name: 'a.tts', code: true, provides: ['x'] },
      { id: 'a.mt', form: 'service', name: 'a.mt', code: true, provides: ['x'] },
    ],
  });
  assert.deepEqual(parsePackSummary(JSON.parse(JSON.stringify(summary))), summary);
  // 没有主组件的包不写 main
  const flat = packMembers({ name: 'P', version: '1.2.0', components: ['tts'] }, reader(FILES));
  assert.ok(flat.ok);
  assert.deepEqual(packSummaryOf({ name: 'P', version: '1.2.0', components: ['tts'] }, flat.members, new Set()).pack, { name: 'P' });
});

test('组合包的 foxpanel 字段：每一种不合格都读不出来；单个组件的字段不当成组合包', () => {
  const one = { id: 'a.b', form: 'skin', name: 'x', code: false };
  const two = { id: 'a.c', form: 'service', name: 'y', code: true, provides: ['x'] };
  const good = { pack: { name: 'P', main: 'a.c' }, components: [one, two] };
  assert.deepEqual(parsePackSummary({ ...good, extra: 1 }), good);
  assert.deepEqual(parsePackSummary({ pack: { name: 'P', description: 5 }, components: [one] }), { pack: { name: 'P' }, components: [one] });
  const bad: unknown[] = [
    null, 'x', one,
    { components: [one] },
    { pack: 'P', components: [one] },
    { pack: {}, components: [one] },
    { pack: { name: '' }, components: [one] },
    { pack: { name: 'P' } },
    { pack: { name: 'P' }, components: [] },
    { pack: { name: 'P' }, components: one },
    { pack: { name: 'P' }, components: [one, { ...two, form: 'nope' }] },
    { pack: { name: 'P' }, components: [one, { ...two, id: 'a.b' }] },
    { pack: { name: 'P', main: 'a.z' }, components: [one, two] },
    { pack: { name: 'P', main: 5 }, components: [one, two] },
  ];
  for (const o of bad) assert.equal(parsePackSummary(o), null, JSON.stringify(o));
  assert.equal(parseSummary(good), null);
});
