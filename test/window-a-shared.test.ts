import test from 'node:test';
import assert from 'node:assert/strict';
import { locale, store } from './window-a-stub.ts';
import { COMPONENT_KINDS } from '../src/shared/manifest.ts';
import { LOCALES } from '../src/shared/types.ts';
import type { ComponentRow, SettingDef } from '@konkon-lab/foxpanel-sdk';

const { kindName, textFrom } = await import('../components/_shared/window/i18n.ts');
const { default: shared } = await import('../components/_shared/window/locales.ts');
const { optionsOf, providerOptions, selectOptions, shownValue } = await import('../components/_shared/window/comp-fields.ts');

test('textFrom：一条文案在各语言下的文字', () => {
  const text = textFrom(shared, 'comp.cancel');
  assert.deepEqual(Object.keys(text).sort(), [...LOCALES].sort());
  assert.deepEqual(text, Object.fromEntries(LOCALES.map(lang => [lang, shared[lang]['comp.cancel']])));
  assert.equal(typeof text === 'object' && text['zh-Hans'], '取消');
});

test('kindName：每个类别在每种语言的共用文案里都有名字', () => {
  assert.equal(kindName('skin'), 'comp.kind.skin');
  for (const kind of COMPONENT_KINDS) {
    for (const lang of LOCALES) assert.ok(shared[lang][`comp.kind.${kind}`], `${lang} 缺 comp.kind.${kind}`);
  }
});

type SelectDef = Extract<SettingDef, { type: 'select' }>;
const voice = (optionsFrom?: SelectDef['optionsFrom']): SettingDef => ({
  key: 'voice', type: 'select', label: '音色', default: 'a',
  options: [{ value: 'a', label: '甲 · 女声' }, { value: 'b', label: { 'zh-Hans': '乙', en: 'B' } }],
  ...(optionsFrom ? { optionsFrom } : {}),
});
const VOICES = [{ id: 'x1', name: '自定义一', model: 'm-1' }, { id: 'x2', name: '', model: '' }, { id: '', name: '没填 ID' }, { id: 'a', name: '和预置重复' }];

test('下拉选项：清单里的标签按「 · 」分出小字，没有自定义时不分组', () => {
  const preset = [{ value: 'a', label: '甲', sub: '女声' }, { value: 'b', label: '乙' }];
  assert.deepEqual(selectOptions(voice(), {}), preset);
  assert.deepEqual(selectOptions(voice({ setting: 'voices', value: 'id', label: 'name' }), { voices: [] }), preset);
  assert.deepEqual(selectOptions(voice({ setting: 'voices', value: 'id', label: 'name' }), { voices: '不是表格' }), preset);
  assert.deepEqual(optionsOf(voice(), {}, 'yanuo.tts'), preset);
  assert.deepEqual(selectOptions({ key: 'on', type: 'toggle', label: '开关', default: true }, {}), []);
});

test('下拉选项：表格里的各行是自定义一组，排在预置前面；没填值的、和预置重复的不要', () => {
  const options = selectOptions(voice({ setting: 'voices', value: 'id', label: 'name' }), { voices: VOICES });
  assert.deepEqual(options, [
    { value: 'x1', label: '自定义一', group: 'cp.customGroup' },
    { value: 'x2', label: 'x2', group: 'cp.customGroup' },
    { value: 'a', label: '甲', sub: '女声', group: 'cp.presetGroup' },
    { value: 'b', label: '乙', group: 'cp.presetGroup' },
  ]);
});

test('下拉选项：optionsFrom 声明了 sub 时自定义选项带那一列当小字，留空的是「自动」', () => {
  const options = selectOptions(voice({ setting: 'voices', value: 'id', label: 'name', sub: 'model' }), { voices: VOICES });
  assert.deepEqual(options.filter(o => o.group === 'cp.customGroup'), [
    { value: 'x1', label: '自定义一', sub: 'm-1', group: 'cp.customGroup' },
    { value: 'x2', label: 'x2', sub: 'cp.auto', group: 'cp.customGroup' },
  ]);
});

// 组件列表：tts 自己也提供合成，a、b 提供合成(b 重命名过)，mt 提供翻译，plain 什么都不提供
function providers(): void {
  const row = (id: string, name: ComponentRow['name'], provides?: string[]): ComponentRow => ({ id, name, ...(provides ? { provides } : {}) }) as ComponentRow;
  store.comps.rows = [
    row('yanuo.b', '合成乙', ['synthesizer']),
    row('yanuo.tts', '语音合成', ['output', 'synthesizer']),
    row('yanuo.plain', '别的'),
    row('yanuo.mt', '翻译', ['translation']),
    row('yanuo.a', { 'zh-Hans': '合成甲', en: 'Synth A' }, ['synthesizer', 'extra']),
  ];
  store.settings.components.names = { 'yanuo.b': '改名的乙' };
  locale.value = 'zh-Hans';
}

test('选用组件的选项：空值在最前，提供这个服务的组件按组件顺序，重命名过的用新名字', () => {
  providers();
  assert.deepEqual(providerOptions('synthesizer', 'yanuo.other'), [
    { value: '', label: 'comp.unpicked' },
    { value: 'yanuo.b', label: '改名的乙' },
    { value: 'yanuo.tts', label: '语音合成' },
    { value: 'yanuo.a', label: '合成甲' },
  ]);
  locale.value = 'en';
  assert.deepEqual(providerOptions('extra', 'yanuo.other'), [{ value: '', label: 'comp.unpicked' }, { value: 'yanuo.a', label: 'Synth A' }]);
  locale.value = 'zh-Hans';
  assert.deepEqual(providerOptions('nobody', 'yanuo.other'), [{ value: '', label: 'comp.unpicked' }]);
});

test('选用组件的选项：不列设置项属于的组件自己', () => {
  providers();
  assert.deepEqual(providerOptions('synthesizer', 'yanuo.tts').map(o => o.value), ['', 'yanuo.b', 'yanuo.a']);
  assert.deepEqual(providerOptions('translation', 'yanuo.mt'), [{ value: '', label: 'comp.unpicked' }]);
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
