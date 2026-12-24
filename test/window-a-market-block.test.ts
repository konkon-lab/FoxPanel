// 安装确认框里不能安装的原因：五种界面语言均有各种原因的文案，参数齐全。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { define, locale, store } from './window-a-stub.ts';
import { LOCALES, type Messages } from '../src/shared/public/base.ts';
import type { ComponentRow, MarketBlock, MarketContent, MarketItem, MarketPackage, MarketSummary } from '@konkon-lab/foxpanel-sdk';

const { blockText } = await import('../components/window-market/src/block-text.ts');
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
// 列表里是 listed 的包，要装的版本内容为 content，因 blocked 不能安装：简体中文的文字；各语言的文字均有文案且互不相同
function textOf(t: TestContext, listed: MarketContent, content: MarketContent | null, blocked: MarketBlock): string {
  t.after(() => { locale.value = 'zh-Hans'; });
  const texts = LOCALES.map(lang => {
    locale.value = lang;
    return blockText(itemOf(listed), pkgOf(content, blocked));
  });
  assert.equal(new Set(texts).size, LOCALES.length);
  for (const text of texts) assert.ok(!/\b(mk|comp)\.|[{}]/.test(text), text);
  locale.value = 'zh-Hans';
  return texts[LOCALES.indexOf('zh-Hans')] ?? '';
}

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

test('不能用于当前程序：文字与不能使用的包相同；适用而没有合格的内容时说明不是组件或组合包，按列表里的种类', t => {
  const old: MarketBlock = { kind: 'unusable', reason: { kind: 'appOld', needs: '0.6.0' } };
  assert.equal(textOf(t, ONE, ONE, old), reasonText(old.reason));
  assert.equal(textOf(t, PACK, null, old), reasonText(old.reason));
  const invalid: MarketBlock = { kind: 'unusable', reason: { kind: 'invalid', errors: ['甲'] } };
  assert.equal(textOf(t, ONE, ONE, invalid), reasonText(invalid.reason));
  assert.match(textOf(t, ONE, null, invalid), /不是 FoxPanel 组件/);
  assert.match(textOf(t, PACK, null, invalid), /不是合格的 FoxPanel 组合包/);
});

test('发布不满一天：带可以安装的时间；仓库没有给出发布时间时说明无法确认，不含时间', t => {
  const until = '2026-12-24T10:20:00.000Z';
  const time = new Date(until).toLocaleString('zh-Hans', { dateStyle: 'short', timeStyle: 'short' });
  assert.ok(textOf(t, ONE, ONE, { kind: 'fresh', until }).includes(`${time} 后方可安装`));
  assert.match(textOf(t, ONE, ONE, { kind: 'fresh', until: null }), /没有给出此版本的发布时间/);
});
