import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick, ref } from 'vue';
import { define, locale, store } from './window-a-stub.ts';
import { logInvalid } from '../components/_shared/window/invalid-data.ts';
import { LOCALES, type Locale } from '../src/shared/public/base.ts';
import { COMPONENT_FORMS } from '../src/shared/public/manifest.ts';
import type { ComponentRow, WindowContext } from '@konkon-lab/foxpanel-sdk';

const { formName, formNameIn, formText, listText, textFrom } = await import('../components/_shared/window/i18n.ts');
const { default: shared } = await import('../components/_shared/window/locales.ts');
const { chosenName, listedName, listedNameOfId, ownName, packKey, packOf } = await import('../components/_shared/window/packs.ts');

test('textFrom：一条文案在各语言下的文字', () => {
  const text = textFrom(shared, 'comp.cancel');
  assert.deepEqual(Object.keys(text).sort(), [...LOCALES].sort());
  assert.deepEqual(text, Object.fromEntries(LOCALES.map(lang => [lang, shared[lang]['comp.cancel']])));
  assert.equal(typeof text === 'object' && text['zh-Hans'], '取消');
});

test('listText：并列名字的分隔符随界面语言', () => {
  const comma = (lang: Locale): Record<string, string> => ({ 'comp.comma': shared[lang]['comp.comma'] });
  define({ 'zh-Hans': comma('zh-Hans'), 'zh-Hant': comma('zh-Hant'), ja: comma('ja'), en: comma('en'), ko: comma('ko') });
  const shown = LOCALES.map(lang => {
    locale.value = lang;
    return [lang, listText(['a', 'b', 'c'])];
  });
  locale.value = 'zh-Hans';
  assert.deepEqual(Object.fromEntries(shown), { 'zh-Hans': 'a、b、c', 'zh-Hant': 'a、b、c', ja: 'a、b、c', en: 'a, b, c', ko: 'a, b, c' });
  assert.equal(listText(['a']), 'a');
});

test('formText：每种形式在每种语言的共用文案里都有叫法', () => {
  assert.equal(formText('skin'), 'comp.form.skin');
  for (const form of COMPONENT_FORMS) {
    for (const lang of LOCALES) assert.ok(shared[lang][`comp.form.${form}`], `${lang} 缺 comp.form.${form}`);
  }
  assert.deepEqual(Object.keys(shared['zh-Hans']).filter(k => k.startsWith('comp.form.')).sort(), COMPONENT_FORMS.map(f => `comp.form.${f}`).sort());
  assert.deepEqual([shared['zh-Hans']['comp.form.part'], shared['zh-Hant']['comp.form.part'], shared.ja['comp.form.part'], shared.en['comp.form.part'], shared.ko['comp.form.part']],
    ['部件', '部件', 'パーツ', 'Part', '부품']);
  assert.deepEqual([shared['zh-Hans']['comp.form.data'], shared['zh-Hant']['comp.form.data'], shared.ja['comp.form.data'], shared.en['comp.form.data'], shared.ko['comp.form.data']],
    ['数据', '資料', 'データ', 'Data', '데이터']);
});

test('类别的名字：已命名的类别按界面语言取其名称', () => {
  locale.value = 'zh-Hans';
  assert.equal(formName({ form: 'part', of: 'side', label: { 'zh-Hans': '侧栏页', en: 'Side pages' } }), '侧栏页');
  assert.equal(formName({ form: 'data', of: 'keyboard', label: '语言' }), '语言');
  locale.value = 'en';
  assert.equal(formName({ form: 'part', of: 'side', label: { 'zh-Hans': '侧栏页', en: 'Side pages' } }), 'Side pages');
  locale.value = 'zh-Hans';
});

test('类别的名字：没起名字的是形式的固定叫法，部件和数据后面带 of', () => {
  for (const form of ['panel', 'skin', 'window', 'service'] as const) assert.equal(formName({ form }), `comp.form.${form}`);
  assert.equal(formName({ form: 'part', of: 'widgets' }), 'comp.form.part · widgets');
  assert.equal(formName({ form: 'data', of: 'keyboard' }), 'comp.form.data · keyboard');
  assert.equal(formName({ form: 'part' }), 'comp.form.part');
  assert.equal(formName({ form: 'service', of: 'keyboard' }), 'comp.form.service');
});

test('只知道形式时的类别名：组件列表里形式和 of 都相同的一行起了名字时用它的，找不到时是固定叫法', () => {
  const shaped = (id: string, more: Partial<ComponentRow>): ComponentRow => ({ id, name: id, ...more }) as ComponentRow;
  const rows = [
    shaped('a', { form: 'part', of: 'side' }),
    shaped('b', { form: 'part', of: 'side', label: '侧栏页' }),
    shaped('c', { form: 'data', of: 'side', label: '别的数据' }),
    shaped('d', { form: 'skin' }),
  ];
  assert.equal(formNameIn({ form: 'part', of: 'side' }, rows), '侧栏页');
  assert.equal(formNameIn({ form: 'data', of: 'side' }, rows), '别的数据');
  assert.equal(formNameIn({ form: 'part', of: 'top' }, rows), 'comp.form.part · top');
  assert.equal(formNameIn({ form: 'skin' }, rows), 'comp.form.skin');
  assert.equal(formNameIn({ form: 'part', of: 'side' }, []), 'comp.form.part · side');
});

// 组合包「甲」：主组件 p.main(重命名成「甲家」)，子组件 p.tts、p.asr；组合包「乙」没有主组件，成员 q.tts；solo 不属于组合包
function packed(): void {
  const row = (id: string, name: string, pack?: string): ComponentRow => ({ id, name, provides: ['synthesizer'], ...(pack ? { pack } : {}) }) as ComponentRow;
  store.comps.rows = [row('p.main', '账号', 'pack-a'), row('p.tts', '语音合成', 'pack-a'), row('p.asr', '语音输入', 'pack-a'), row('q.tts', '语音合成', 'pack-b'), row('solo', '单个')];
  store.comps.packs = [
    { name: 'pack-a', title: '包甲', version: '1.0.0', main: 'p.main', ids: ['p.main', 'p.tts', 'p.asr'], lead: 'p.main' },
    { name: 'pack-b', title: '包乙', version: '1.0.0', main: null, ids: ['q.tts'], lead: 'q.tts' },
  ];
  store.settings.components.names = { 'p.main': '甲家', 'p.asr': '听' };
  locale.value = 'zh-Hans';
}
const rowOf = (id: string): ComponentRow => store.comps.rows.find(r => r.id === id) ?? ({ id, name: id } as ComponentRow);

test('服务数据不合格：加载时和之后新出现的各记一行，已记的不重复，恢复合格后再次不合格时重新记；停止后不记', async () => {
  const bad = ref<string[]>(['a.x']);
  const logs: string[] = [];
  let stop = (): void => {};
  const ctx = { log: (text: string, level: string) => logs.push(`${level} ${text}`), effect: (run: () => () => void) => { stop = run(); } };
  logInvalid(ctx as unknown as WindowContext, 'card', () => [...bad.value]);
  assert.deepEqual(logs.splice(0), ['error invalid card: a.x']);
  const set = async (ids: string[]): Promise<string[]> => {
    bad.value = ids;
    await nextTick();
    return logs.splice(0);
  };
  assert.deepEqual(await set(['a.x', 'b.y']), ['error invalid card: b.y']);
  assert.deepEqual(await set(['b.y']), []);
  assert.deepEqual(await set(['b.y', 'a.x']), ['error invalid card: a.x']);
  stop();
  assert.deepEqual(await set(['c.z']), []);
});

test('组合包的规则：组件属于的包、组件页中组合包层级的 key', () => {
  packed();
  assert.equal(packOf(rowOf('p.tts'), store.comps.packs)?.name, 'pack-a');
  assert.equal(packOf(rowOf('solo'), store.comps.packs), undefined);
  assert.equal(packOf({ pack: 'gone' }, store.comps.packs), undefined);
  assert.equal(packKey('pack-a'), 'p:pack-a');
});

test('名字：被选用的地方子组件显示主组件的名字，平铺列出时是「主组件的名字 · 自己的名字」；别的组件都是自己的名字', () => {
  packed();
  assert.deepEqual(['p.main', 'p.tts', 'p.asr', 'q.tts', 'solo'].map(id => ownName(rowOf(id))), ['甲家', '语音合成', '听', '语音合成', '单个']);
  assert.deepEqual(['p.main', 'p.tts', 'p.asr', 'q.tts', 'solo'].map(id => chosenName(rowOf(id))), ['甲家', '甲家', '甲家', '语音合成', '单个']);
  assert.deepEqual(['p.main', 'p.tts', 'p.asr', 'q.tts', 'solo'].map(id => listedName(rowOf(id))), ['甲家', '甲家 · 语音合成', '甲家 · 听', '语音合成', '单个']);
  assert.equal(listedNameOfId('p.tts'), '甲家 · 语音合成');
  assert.equal(listedNameOfId('nobody'), 'nobody');
  // 主组件没装着(被别的来源盖住时包里没有主组件)：子组件显示自己的名字
  store.comps.rows = store.comps.rows.filter(r => r.id !== 'p.main');
  assert.equal(chosenName(rowOf('p.tts')), '语音合成');
  assert.equal(listedName(rowOf('p.tts')), '语音合成');
});
