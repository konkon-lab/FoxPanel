// 宿主的设置项控件的数据(src/renderer/controls/fields.ts)和组件名字的规则(names.ts)：fields.ts 导入的 store、locale、t 由 window-a-stub.ts 的模块钩子换成假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { componentRow, offer } from './component-row.ts';
import { locale, store } from './window-a-stub.ts';
import type { ComponentRow, SettingDef } from '@konkon-lab/foxpanel-sdk';

const { optionsOf, providerOptions, selectOptions, shownValue } = await import('../src/renderer/controls/fields.ts');
const { chosenNameIn, listedNameIn, mainOf } = await import('../src/shared/names.ts');

type SelectDef = Extract<SettingDef, { type: 'select' }>;
const voice = (optionsFrom?: SelectDef['optionsFrom']): SettingDef => ({
  key: 'voice', type: 'select', label: '音色', default: 'a',
  options: [{ value: 'a', label: '甲', sub: { 'zh-Hans': '女声', en: 'Female' } }, { value: 'b', label: { 'zh-Hans': '乙 · 二', en: 'B' } }],
  ...(optionsFrom ? { optionsFrom } : {}),
});
const VOICES = [{ id: 'x1', name: '自定义一', model: 'm-1' }, { id: 'x2', name: '', model: '' }, { id: '', name: '没填 ID' }, { id: 'a', name: '和预置重复' }];

test('下拉选项：名字和小字各按界面语言取自清单，名字整段显示；没有自定义时不分组', () => {
  const preset = [{ value: 'a', label: '甲', sub: '女声' }, { value: 'b', label: '乙 · 二' }];
  assert.deepEqual(selectOptions(voice(), {}), preset);
  assert.deepEqual(selectOptions(voice({ setting: 'voices', value: 'id', label: 'name' }), { voices: [] }), preset);
  assert.deepEqual(selectOptions(voice({ setting: 'voices', value: 'id', label: 'name' }), { voices: '不是表格' }), preset);
  assert.deepEqual(optionsOf(voice(), {}, 'yanuo.tts'), preset);
  assert.deepEqual(selectOptions({ key: 'on', type: 'toggle', label: '开关', default: true }, {}), []);
});

test('下拉选项：表格里的各行是自定义一组，排在预置前面；未填写值的、与预置重复的不予列出', () => {
  const options = selectOptions(voice({ setting: 'voices', value: 'id', label: 'name' }), { voices: VOICES });
  assert.deepEqual(options, [
    { value: 'x1', label: '自定义一', group: 'core.customGroup' },
    { value: 'x2', label: 'x2', group: 'core.customGroup' },
    { value: 'a', label: '甲', sub: '女声', group: 'core.presetGroup' },
    { value: 'b', label: '乙 · 二', group: 'core.presetGroup' },
  ]);
});

test('下拉选项：optionsFrom 声明了 sub 时自定义选项以该列作为副文本，留空的是「自动」', () => {
  const options = selectOptions(voice({ setting: 'voices', value: 'id', label: 'name', sub: 'model' }), { voices: VOICES });
  assert.deepEqual(options.filter(o => o.group === 'core.customGroup'), [
    { value: 'x1', label: '自定义一', sub: 'm-1', group: 'core.customGroup' },
    { value: 'x2', label: 'x2', sub: 'core.auto', group: 'core.customGroup' },
  ]);
});

// 组件列表：tts 自己也提供合成，a、b 提供合成(b 重命名过)，mt 提供翻译，plain 什么都不提供
function providers(): void {
  const row = (id: string, name: ComponentRow['name'], provides: string[]): ComponentRow => componentRow(id, { name, provides: provides.map(x => offer(x)) });
  store.comps.rows = [
    row('yanuo.b', '合成乙', ['synthesizer']),
    row('yanuo.tts', '语音合成', ['output', 'synthesizer']),
    row('yanuo.plain', '别的', []),
    row('yanuo.mt', '翻译', ['translation']),
    row('yanuo.a', { 'zh-Hans': '合成甲', en: 'Synth A' }, ['synthesizer', 'extra']),
  ];
  store.comps.packs = [];
  store.settings.components.names = { 'yanuo.b': '改名的乙' };
  locale.value = 'zh-Hans';
}

test('选用组件的选项：空值在最前，提供这个服务的组件按组件顺序，重命名过的用新名字', () => {
  providers();
  assert.deepEqual(providerOptions('synthesizer', 'yanuo.other'), [
    { value: '', label: 'core.unpicked' },
    { value: 'yanuo.b', label: '改名的乙' },
    { value: 'yanuo.tts', label: '语音合成' },
    { value: 'yanuo.a', label: '合成甲' },
  ]);
  locale.value = 'en';
  assert.deepEqual(providerOptions('extra', 'yanuo.other'), [{ value: '', label: 'core.unpicked' }, { value: 'yanuo.a', label: 'Synth A' }]);
  locale.value = 'zh-Hans';
  assert.deepEqual(providerOptions('nobody', 'yanuo.other'), [{ value: '', label: 'core.unpicked' }]);
});

test('选用组件的选项：不列设置项属于的组件自己', () => {
  providers();
  assert.deepEqual(providerOptions('synthesizer', 'yanuo.tts').map(o => o.value), ['', 'yanuo.b', 'yanuo.a']);
  assert.deepEqual(providerOptions('translation', 'yanuo.mt'), [{ value: '', label: 'core.unpicked' }]);
  const def: SettingDef = { key: 'provider', type: 'provider', label: '合成服务', service: 'synthesizer', default: '' };
  assert.deepEqual(optionsOf(def, {}, 'yanuo.tts'), providerOptions('synthesizer', 'yanuo.tts'));
  assert.deepEqual(optionsOf(def, {}, 'yanuo.a').map(o => o.value), ['', 'yanuo.b', 'yanuo.tts']);
});

test('下拉里显示的值：选用的组件不在选项里时按未选择显示；别的设置项的值原样', () => {
  providers();
  const def: SettingDef = { key: 'provider', type: 'provider', label: '合成服务', service: 'synthesizer', default: '' };
  const options = optionsOf(def, {}, 'yanuo.tts');
  assert.equal(shownValue(def, 'yanuo.a', options), 'yanuo.a');
  assert.equal(shownValue(def, 'yanuo.gone', options), '');
  assert.equal(shownValue(def, undefined, options), '');
  const model: SettingDef = { key: 'voice', type: 'select', label: '音色', default: 'a', options: [{ value: 'a', label: '甲' }] };
  assert.equal(shownValue(model, 'custom-voice', optionsOf(model, {}, 'yanuo.tts')), 'custom-voice');
});

// 组合包「甲」：主组件 p.main(重命名成「甲家」)，子组件 p.tts、p.asr；组合包「乙」没有主组件，成员 q.tts；solo 不属于组合包
function packed(): void {
  const row = (id: string, name: string, pack?: string): ComponentRow => componentRow(id, { name, provides: [offer('synthesizer')], ...(pack ? { pack } : {}) });
  store.comps.rows = [row('p.main', '账号', 'pack-a'), row('p.tts', '语音合成', 'pack-a'), row('p.asr', '语音输入', 'pack-a'), row('q.tts', '语音合成', 'pack-b'), row('solo', '单个')];
  store.comps.packs = [
    { name: 'pack-a', title: '包甲', version: '1.0.0', main: 'p.main', ids: ['p.main', 'p.tts', 'p.asr'], lead: 'p.main' },
    { name: 'pack-b', title: '包乙', version: '1.0.0', main: null, ids: ['q.tts'], lead: 'q.tts' },
  ];
  store.settings.components.names = { 'p.main': '甲家', 'p.asr': '听' };
  locale.value = 'zh-Hans';
}
const rowOf = (id: string): ComponentRow => store.comps.rows.find(r => r.id === id) ?? componentRow(id);

test('名字的规则：按给的组件列表、组合包、重命名表和语言；子组件被选用时显示主组件的名字，平铺列出时前面带主组件的名字', () => {
  packed();
  const src = { rows: [rowOf('p.tts'), componentRow('m', { name: { 'zh-Hans': '主', en: 'Main' } })], packs: [{ name: 'pack-a', title: '包', version: '1.0.0', main: 'm', ids: ['m', 'p.tts'], lead: 'm' }], names: {}, locale: 'en' as const };
  assert.equal(chosenNameIn(rowOf('p.tts'), src), 'Main');
  assert.equal(listedNameIn(rowOf('p.tts'), src), 'Main · 语音合成');
  assert.equal(mainOf(rowOf('p.tts'), src)?.id, 'm');
  assert.equal(mainOf(src.rows[1]!, src), undefined);
  // 主组件没装着：子组件显示自己的名字
  const alone = { ...src, rows: [rowOf('p.tts')] };
  assert.equal(chosenNameIn(rowOf('p.tts'), alone), '语音合成');
  assert.equal(listedNameIn(rowOf('p.tts'), alone), '语音合成');
});

test('选用组件的选项：组合包的子组件显示主组件的名字，值仍是子组件的 id；因此重名的选项附加自身名称', () => {
  packed();
  store.comps.rows = store.comps.rows.map(r => (r.id === 'p.asr' ? { ...r, provides: [offer('recognizer')] } : r));
  assert.deepEqual(providerOptions('synthesizer', 'yanuo.tts'), [
    { value: '', label: 'core.unpicked' },
    { value: 'p.main', label: '甲家' },
    { value: 'p.tts', label: '甲家 · 语音合成' },
    { value: 'q.tts', label: '语音合成' },
    { value: 'solo', label: '单个' },
  ]);
  assert.deepEqual(providerOptions('recognizer', 'yanuo.asr'), [{ value: '', label: 'core.unpicked' }, { value: 'p.asr', label: '甲家' }]);
  // 主组件自己不提供这个服务时，子组件只显示主组件的名字
  store.comps.rows = store.comps.rows.map(r => (r.id === 'p.main' ? { ...r, provides: [] } : r));
  assert.deepEqual(providerOptions('synthesizer', 'yanuo.tts').map(o => o.label), ['core.unpicked', '甲家', '语音合成', '单个']);
});
