// 安装确认框里不能安装的原因、选择较早版本的原因：五种界面语言均有各种原因的文案，参数齐全。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { define, locale, store } from './window-a-stub.ts';
import { LOCALES, type Messages } from '../src/shared/public/base.ts';
import type { ComponentRow, MarketBlock, MarketContent, MarketItem, MarketPackage, MarketSummary, MarketVersion } from '@konkon-lab/foxpanel-sdk';

const { blockText, earlierText } = await import('../components/window-market/src/block-text.ts');
const { reasonText } = await import('../components/_shared/window/unusable.ts');
const { messages } = await import('../components/window-market/src/i18n.ts');
define(Object.fromEntries(LOCALES.map(lang => [lang, Object.assign({}, ...messages.map(m => m[lang]))])) as Messages);

const summary = (id: string): MarketSummary => ({ id, form: 'service', name: id, code: true });
const ONE: MarketContent = { kind: 'component', component: summary('v.tts') };
const PACK: MarketContent = { kind: 'pack', pack: { name: '某家语音', main: 'v.main', components: [summary('v.main'), summary('v.tts')] } };
const itemOf = (content: MarketContent): MarketItem => ({
  name: 'foxpanel-x', version: '1.0.0', reason: null, description: '', date: '', publisher: '', downloads: 0, repository: '', content,
});
const pkgOf = (content: MarketContent | null, blocked: MarketBlock): MarketPackage & { blocked: MarketBlock } => ({
  name: 'foxpanel-x', version: '1.0.0', versions: [], license: 'MIT', readme: '', content, blocked,
});
// write 写出的简体中文文字；各语言的文字均有文案且互不相同
function everyLanguage(t: TestContext, write: () => string): string {
  t.after(() => { locale.value = 'zh-Hans'; });
  const texts = LOCALES.map(lang => {
    locale.value = lang;
    return write();
  });
  assert.equal(new Set(texts).size, LOCALES.length);
  for (const text of texts) assert.ok(!/\b(mk|comp)\.|[{}]/.test(text), text);
  locale.value = 'zh-Hans';
  return texts[LOCALES.indexOf('zh-Hans')] ?? '';
}
// 列表里是 listed 的包，要装的版本内容为 content，因 blocked 不能安装时的文字
const textOf = (t: TestContext, listed: MarketContent, content: MarketContent | null, blocked: MarketBlock): string =>
  everyLanguage(t, () => blockText(itemOf(listed), pkgOf(content, blocked)));

test('组件重复：列出各组件在组件列表里的名字和 id，组合包的成员带主组件的名字；组合包和组件包的说明不同', t => {
  t.after(() => { Object.assign(store.comps, { rows: [], packs: [] }); });
  const row = (id: string, name: string, pack?: string): ComponentRow => ({ id, name, ...(pack === undefined ? {} : { pack }) }) as ComponentRow;
  store.comps.rows = [row('v.solo', '甲'), row('v.main', '某家', 'foxpanel-pack-x'), row('v.tts', '语音合成', 'foxpanel-pack-x')];
  store.comps.packs = [{ name: 'foxpanel-pack-x', title: '某家语音', version: '1.0.0', main: 'v.main', ids: ['v.main', 'v.tts'], lead: 'v.main' }];
  const blocked: MarketBlock = { kind: 'duplicate', ids: ['v.solo', 'v.tts'] };
  const list = '甲 [v.solo]、某家 · 语音合成 [v.tts]';
  assert.ok(textOf(t, PACK, PACK, blocked).includes(`已由其他来源安装，无法安装此组合包：${list}`));
  assert.ok(textOf(t, ONE, ONE, blocked).includes(`属于已安装的组合包，无法单独安装：${list}`));
});

test('不能用于当前程序：原因之后写明更新程序或等待作者更新；适用而没有合格的内容时说明不是组件或组合包，按列表里的种类', t => {
  const old: MarketBlock = { kind: 'unusable', reason: { kind: 'appOld', needs: '0.6.0' } };
  assert.equal(textOf(t, ONE, ONE, old), `${reasonText(old.reason)}请先更新程序。`);
  assert.equal(textOf(t, PACK, null, old), `${reasonText(old.reason)}请先更新程序。`);
  const appNew: MarketBlock = { kind: 'unusable', reason: { kind: 'appNew', range: '^0.4.0' } };
  assert.equal(textOf(t, ONE, ONE, appNew), `${reasonText(appNew.reason)}需等待作者更新。`);
  assert.equal(textOf(t, ONE, ONE, { kind: 'unusable', reason: { kind: 'missing' } }), '没有写明适用的程序版本，不能安装。需等待作者更新。');
  const invalid: MarketBlock = { kind: 'unusable', reason: { kind: 'invalid', errors: ['甲'] } };
  assert.equal(textOf(t, ONE, ONE, invalid), `${reasonText(invalid.reason)}需等待作者更新。`);
  assert.match(textOf(t, ONE, null, invalid), /不是 FoxPanel 组件/);
  assert.match(textOf(t, PACK, null, invalid), /不是合格的 FoxPanel 组合包/);
});

test('选择较早的适用版本：写明最新的版本和它不适用的原因；最新的版本适用、所选版本不适用或不在列表里时没有说明', t => {
  const newest: MarketVersion = { version: '4.0.0', reason: { kind: 'appOld', needs: '0.7.0' } };
  const pkgAt = (version: string, versions: MarketVersion[]): MarketPackage => ({ name: 'foxpanel-x', version, versions, license: '', readme: '', content: ONE, blocked: null });
  const list = [newest, { version: '3.4.0', reason: null }, { version: '3.0.0', reason: null }, { version: '2.0.0', reason: { kind: 'missing' as const } }];
  assert.equal(everyLanguage(t, () => earlierText(pkgAt('3.4.0', list)) ?? ''), '最新的 4.0.0 至少需要程序 0.7.0，当前为 0.5.0。已选择适用的 3.4.0。');
  assert.match(earlierText(pkgAt('3.0.0', list)) ?? '', /已选择适用的 3\.0\.0。$/);
  for (const [version, versions] of [['4.0.0', list], ['2.0.0', list], ['4.1.0', list], ['3.0.0', list.slice(1)], ['1.0.0', []]] as const) {
    assert.equal(earlierText(pkgAt(version, [...versions])), null);
  }
});

test('发布不满一天：带可以安装的时间；仓库没有给出发布时间时说明无法确认，不含时间', t => {
  const until = '2026-12-24T10:20:00.000Z';
  const time = new Date(until).toLocaleString('zh-Hans', { dateStyle: 'short', timeStyle: 'short' });
  assert.ok(textOf(t, ONE, ONE, { kind: 'fresh', until }).includes(`${time} 后方可安装`));
  assert.match(textOf(t, ONE, ONE, { kind: 'fresh', until: null }), /没有给出此版本的发布时间/);
});
