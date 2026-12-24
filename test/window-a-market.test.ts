import test from 'node:test';
import assert from 'node:assert/strict';
import './window-a-stub.ts';
import type { ComponentForm, ComponentRow, MarketContent, MarketItem, MarketPack, MarketSummary, PackInfo, UnusableInstalled } from '@konkon-lab/foxpanel-sdk';

const { cardOf, categoriesOf, categoryCounts, conflictsOf, found, listedMembers, membersOf, MEMBERS_SHOWN, replacedVersion, shownBy } = await import('../components/window-market/src/cards.ts');
const { BROKEN_KEY } = await import('../components/_shared/window/unusable.ts');

const summary = (id: string, form: ComponentForm, code: boolean, name = id): MarketSummary => ({ id, form, name, code });
const listing = (name: string, content: MarketContent): MarketItem => ({
  name, version: '1.2.0', reason: null, description: 'npm 上的简介', date: '2026-12-01', publisher: 'someone', downloads: 10, repository: '', content,
});
const item = (name: string, component: MarketSummary): MarketItem => listing(name, { kind: 'component', component });
const packItem = (name: string, pack: MarketPack): MarketItem => listing(name, { kind: 'pack', pack });
const row = (id: string, more: Partial<ComponentRow> = {}): ComponentRow => ({ id, name: id, version: '1.2.0', dev: false, form: 'service', ...more }) as ComponentRow;

// 组合包：主组件 v.main 只有设置，v.tts、v.asr 带程序
const MEMBERS = [summary('v.main', 'service', false, '某家'), summary('v.tts', 'service', true, '语音合成'), summary('v.asr', 'service', true, '语音输入')];
const VOICE: MarketPack = { name: { 'zh-Hans': '某家语音', en: 'Voice' }, description: '包的简介', main: 'v.main', components: MEMBERS };
const PACK = packItem('foxpanel-pack-voice', VOICE);
const INFO: PackInfo = { name: PACK.name, title: '某家语音', version: '1.2.0', main: 'v.main', ids: ['v.main', 'v.tts', 'v.asr'], lead: 'v.main' };
const packRows = (version: string): ComponentRow[] => INFO.ids.map(id => row(id, { npm: PACK.name, pack: PACK.name, version }));
const src = (rows: ComponentRow[] = [], packs: PackInfo[] = [], unusable: UnusableInstalled[] = []) => ({ rows, packs, unusable, locale: 'zh-Hans' as const });
// 装着而不能使用的包；npm 为 null 时不是从 npm 装的
const broken = (npm: string | null, ids: string[], version: string | null): UnusableInstalled => ({
  name: '坏的', version, ids, reason: { kind: 'appNew', range: '^0.4.0' }, folder: 'C:/data/bad', dev: false, ...(npm === null ? {} : { npm }),
});

test('市场卡片：单组件包按同 id 的组件算状态，没从 npm 装过这个包算未安装', () => {
  const one = item('foxpanel-component-one', { ...summary('a.one', 'skin', false, '皮肤一'), description: '清单里的简介' });
  const card = cardOf(one, src());
  assert.deepEqual([card.body, card.name, card.desc, card.forms, card.dataOnly, card.state, card.open],
    [{ kind: 'component', category: 'comp.form.skin' }, '皮肤一', '清单里的简介', ['skin'], true, 'notInstalled', null]);
  assert.equal(cardOf(one, src([row('a.one', { npm: one.name })])).state, 'installed');
  assert.equal(cardOf(one, src([row('a.one', { npm: one.name, version: '1.0.0' })])).state, 'updatable');
  // 装着的比仓库里的新(仓库尚未收录或标签落后)：不提示更新；预发布版本低于同号的正式版
  assert.equal(cardOf(one, src([row('a.one', { npm: one.name, version: '1.3.0' })])).state, 'installed');
  assert.equal(cardOf(one, src([row('a.one', { npm: one.name, version: '1.2.0-beta.1' })])).state, 'updatable');
  // 本地装的同 id 组件：未安装，但能打开
  const local = cardOf(one, src([row('a.one')]));
  assert.deepEqual([local.state, local.open, local.installed], ['notInstalled', { component: 'a.one' }, null]);
  assert.equal(cardOf(item('foxpanel-component-two', summary('a.two', 'service', true)), src()).desc, 'npm 上的简介');
});

test('市场卡片：列出的版本不适用于当前程序时，已安装的包不算可更新', () => {
  const reason = { kind: 'appOld', needs: '0.6.0' } as const;
  const one = { ...item('foxpanel-component-one', summary('a.one', 'skin', false)), reason };
  assert.equal(cardOf(one, src()).state, 'notInstalled');
  assert.equal(cardOf(one, src([row('a.one', { npm: one.name, version: '1.0.0' })])).state, 'installed');
  assert.equal(cardOf({ ...PACK, reason }, src(packRows('1.1.0'), [{ ...INFO, version: '1.1.0' }])).state, 'installed');
});

test('市场卡片：装着而不能使用的包算已安装，能直接更换为适用的版本，「打开」去组件页的「加载失败」', () => {
  const one = item('foxpanel-component-one', summary('a.one', 'skin', false));
  const card = (more: Partial<MarketItem>, version: string | null, rows: ComponentRow[] = []) => {
    const c = cardOf({ ...one, ...more }, src(rows, [], [broken(one.name, ['a.one'], version)]));
    return [c.state, c.installed, c.open];
  };
  const open = { group: BROKEN_KEY };
  assert.deepEqual(card({}, '1.0.0'), ['updatable', '1.0.0', open]);
  // 装着的比适用的版本新、版本无法读取：均能更换；与列出的版本相同、列出的版本也不适用：不能
  assert.deepEqual(card({}, '2.0.0'), ['updatable', '2.0.0', open]);
  assert.deepEqual(card({}, null), ['updatable', null, open]);
  assert.deepEqual(card({}, '1.2.0'), ['installed', '1.2.0', open]);
  assert.deepEqual(card({ reason: { kind: 'missing' } }, '1.0.0'), ['installed', '1.0.0', open]);
  // 同 id 能用的另一份来自其他来源：状态仍按这个包算
  assert.deepEqual(card({}, '1.0.0', [row('a.one')]), ['updatable', '1.0.0', open]);
  // 别的包、不是从 npm 装的不影响
  for (const npm of ['foxpanel-component-two', null]) assert.equal(cardOf(one, src([], [], [broken(npm, ['a.one'], '1.0.0')])).state, 'notInstalled');
  const pack = cardOf(PACK, src([], [], [broken(PACK.name, INFO.ids, '1.1.0')]));
  assert.deepEqual([pack.state, pack.installed, pack.open], ['updatable', '1.1.0', open]);
});

test('市场卡片：组合包一张卡片，标题和简介是包的，成员表标出主组件，全部成员都不带程序才算纯数据', () => {
  const card = cardOf(PACK, src());
  assert.deepEqual([card.name, card.desc, card.forms, card.dataOnly, card.state, card.open], ['某家语音', '包的简介', ['service'], false, 'notInstalled', null]);
  const members = [
    { id: 'v.main', name: '某家', category: 'comp.form.service', code: false, main: true },
    { id: 'v.tts', name: '语音合成', category: 'comp.form.service', code: true, main: false },
    { id: 'v.asr', name: '语音输入', category: 'comp.form.service', code: true, main: false },
  ];
  assert.deepEqual(card.body, { kind: 'pack', members, listed: members, more: 0 });
  assert.equal(cardOf(PACK, { ...src(), locale: 'en' }).name, 'Voice');
  const data: MarketPack = { name: '数据包', main: null, components: MEMBERS.map(m => ({ ...m, code: false })) };
  const plain = cardOf(packItem('foxpanel-pack-data', data), src());
  assert.deepEqual([plain.dataOnly, plain.desc, membersOf(data, src()).some(m => m.main)], [true, 'npm 上的简介', false]);
});

test('市场卡片：组合包的状态按包算，「打开」跳转到主组件的详情，没有主组件时去组合包页', () => {
  const same = cardOf(PACK, src(packRows('1.2.0'), [INFO]));
  assert.deepEqual([same.state, same.open, same.installed], ['installed', { component: 'v.main' }, '1.2.0']);
  const old = cardOf(PACK, src(packRows('1.1.0'), [{ ...INFO, version: '1.1.0' }]));
  assert.deepEqual([old.state, old.installed], ['updatable', '1.1.0']);
  const headless = cardOf(PACK, src(packRows('1.2.0'), [{ ...INFO, main: null }]));
  assert.deepEqual(headless.open, { group: 'p:foxpanel-pack-voice' });
  // 随程序带着的同一个包(不是从 npm 装的)：未安装，能打开主组件
  const bundled = cardOf(PACK, src(INFO.ids.map(id => row(id, { pack: PACK.name })), [INFO]));
  assert.deepEqual([bundled.state, bundled.open], ['notInstalled', { component: 'v.main' }]);
  // 成员由其他来源安装而本包未安装时，打开该组件
  const stray = cardOf(PACK, src([row('v.tts', { npm: 'foxpanel-component-old-tts' })]));
  assert.deepEqual([stray.state, stray.open, stray.installed], ['notInstalled', { component: 'v.tts' }, null]);
});

test('市场卡片的成员表：不超过 5 个全列，更多时列前 4 个，其余数个数', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, name: `m${i}`, category: '', code: false, main: false }));
  assert.equal(MEMBERS_SHOWN, 5);
  assert.deepEqual([listedMembers(many(5)).listed.length, listedMembers(many(5)).more], [5, 0]);
  assert.deepEqual([listedMembers(many(6)).listed.map(m => m.id), listedMembers(many(6)).more], [['m0', 'm1', 'm2', 'm3'], 2]);
  assert.deepEqual(listedMembers([]), { listed: [], more: 0 });
});

test('市场的类别：组合包算「组合包」，也算它含的各种形式；筛选和搜索随之生效', () => {
  const mixed = [summary('x.panel', 'panel', true), summary('x.skin', 'skin', false), summary('x.skin2', 'skin', false)];
  const cards = [
    cardOf(item('foxpanel-component-one', summary('a.one', 'skin', false)), src()),
    cardOf(PACK, src()),
    cardOf(packItem('foxpanel-pack-mixed', { name: '混合', main: null, components: mixed }), src()),
  ];
  assert.deepEqual(categoryCounts(cards), [{ key: 'skin', count: 2 }, { key: 'service', count: 1 }, { key: 'panel', count: 1 }, { key: 'pack', count: 2 }]);
  assert.deepEqual(categoriesOf(cards[2]!), ['panel', 'skin', 'pack']);
  assert.deepEqual(categoryCounts([cards[0]!]), [{ key: 'skin', count: 1 }]);
  const shown = (f: Partial<Parameters<typeof shownBy>[1]>): string[] => cards.filter(c => shownBy(c, { category: '', state: '', dataOnly: false, ...f })).map(c => c.name);
  assert.deepEqual(shown({}), ['a.one', '某家语音', '混合']);
  assert.deepEqual(shown({ category: 'pack' }), ['某家语音', '混合']);
  assert.deepEqual(shown({ category: 'skin' }), ['a.one', '混合']);
  assert.deepEqual(shown({ category: 'service' }), ['某家语音']);
  assert.deepEqual(shown({ dataOnly: true }), ['a.one']);
  assert.deepEqual(shown({ state: 'installed' }), []);
  assert.deepEqual(cards.filter(c => found(c, '语音输入')).map(c => c.name), ['某家语音']);
  assert.deepEqual(cards.filter(c => found(c, 'pack-mixed')).map(c => c.name), ['混合']);
});

test('安装确认：单组件包的 id 属于从 npm 装的别的组合包时列出来；本地装的、别的单组件包、开发文件夹里的组合包、同一个包换版本不算', () => {
  const one = 'foxpanel-component-one';
  const conflicts = (id: string, rows: ComponentRow[]): string[] => conflictsOf(one, { kind: 'component', component: summary(id, 'service', true) }, rows).map(r => r.id);
  assert.deepEqual(conflicts('v.tts', packRows('1.1.0')), ['v.tts']);
  assert.deepEqual(conflicts('v.none', packRows('1.1.0')), []);
  assert.deepEqual(conflicts('v.tts', [row('v.tts')]), []);
  assert.deepEqual(conflicts('v.tts', [row('v.tts', { npm: 'foxpanel-component-old-tts' })]), []);
  assert.deepEqual(conflicts('v.tts', [row('v.tts', { npm: one })]), []);
  assert.deepEqual(conflicts('v.tts', [row('v.tts', { dev: true, pack: 'dev-pack' })]), []);
});

test('安装确认：组合包的成员和已装的别的来源的组件重复时列出来；同一个包换版本、开发文件夹不算', () => {
  const conflicts = (rows: ComponentRow[]): string[] => conflictsOf(PACK.name, PACK.content, rows).map(r => r.id);
  assert.deepEqual(conflicts(packRows('1.1.0')), []);
  assert.deepEqual(conflicts([row('v.tts', { npm: 'foxpanel-component-old-tts' }), row('other')]), ['v.tts']);
  assert.deepEqual(conflicts([row('v.asr')]), ['v.asr']);
  assert.deepEqual(conflicts([row('v.asr', { dev: true })]), []);
  assert.deepEqual(conflicts([row('v.asr', { pack: PACK.name })]), []);
});

test('安装确认：组合包按从 npm 装的这个包显示被替换的版本，单组件包按同 id 的组件，不能使用的也算；带程序的成员个数', () => {
  const ids = INFO.ids;
  assert.equal(replacedVersion(PACK, src(packRows('1.1.0'))), '1.1.0');
  assert.equal(replacedVersion(PACK, src([row('v.main')])), null);
  assert.equal(replacedVersion(PACK, src([], [], [broken(PACK.name, ids, '1.0.0')])), '1.0.0');
  assert.equal(replacedVersion(PACK, src([], [], [broken('foxpanel-pack-other', ids, '1.0.0')])), null);
  const one = item('foxpanel-component-one', summary('a.one', 'skin', false));
  assert.equal(replacedVersion(one, src([row('a.one', { version: '0.9.0' })])), '0.9.0');
  assert.equal(replacedVersion(one, src()), null);
  assert.equal(replacedVersion(one, src([], [], [broken(one.name, [], '0.8.0')])), '0.8.0');
  assert.equal(replacedVersion(one, src([], [], [broken(null, ['a.one'], '0.7.0')])), '0.7.0');
  assert.equal(membersOf(VOICE, src()).filter(m => m.code).length, 2);
});
