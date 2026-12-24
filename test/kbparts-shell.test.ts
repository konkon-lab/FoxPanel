import { FakeElement } from './vue-dom.ts';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { markRaw, nextTick, reactive } from 'vue';
import type { PanelPart } from '@konkon-lab/foxpanel-sdk';
import { TEXT as THEME_TEXT } from '../components/button-theme/src/words.ts';
import { FRAME_STYLE, GAP, PAD, panelWidth, SIDE } from '../components/shell-classic/src/frame.ts';
import { activePage, readIcon } from '../components/shell-classic/src/tabs.ts';
import { TEXT, type RequiredSlot } from '../components/shell-classic/src/words.ts';
import { shapeOf } from '../src/shared/manifest.ts';
import { isObject } from '../src/shared/util.ts';
import { LOCALES, type Locale } from '../src/shared/public/base.ts';
import { manifestOf } from './component-config.ts';
import { loadPage } from './component-context.ts';
import { inPart, partRules, styleOf } from './style-cascade.ts';

// 经典外壳：键盘面板的根组件。清单、插槽、缺件提示、页签、键区显示的布局、面板宽度随键区调整；侧栏的日夜切换按钮。

const { default: shell } = await import('../components/shell-classic/src/panel.ts');
const { default: theme } = await import('../components/button-theme/src/page.ts');

const MANIFEST = manifestOf('components/shell-classic');
const PANEL = MANIFEST.panel ?? assert.fail('没有 panel');
// 有缺件提示的插槽
const REQUIRED = Object.keys(TEXT['zh-Hans']) as RequiredSlot[];

test('经典外壳的清单：形式是面板，入口在 panel.page，声明五个插槽，各起了五种语言的名字；不写 requires(输入法关着时面板还在)', () => {
  const m = MANIFEST;
  assert.deepEqual([m.id, shapeOf(m), m.page, m.requires, m.provides], ['yanuo.shell-classic', { form: 'panel' }, undefined, {}, {}]);
  const { names, ...panel } = PANEL;
  assert.deepEqual(Object.keys(names), panel.slots);
  for (const [slot, name] of Object.entries(names)) assert.deepEqual(Object.keys(isObject(name) ? name : {}), [...LOCALES], slot);
  assert.deepEqual([names['candidates'], names['layout']].map(name => (isObject(name) ? name['zh-Hans'] : name)), ['候选栏', '键盘布局']);
  assert.deepEqual(panel, {
    page: 'panel.js', width: 1400, height: 490, scale: 1, fps: 60, meters: 0.8, minMeters: 0.4, maxMeters: 1.6,
    anchor: 'world', spawn: 'low', glance: false, keep: true, sound: true, focusable: false,
    slots: ['candidates', 'textfield', 'layout', 'sidepage', 'sidebutton'],
    // 候选栏和输入框的插槽只放一个部件
    single: ['candidates', 'textfield'], pieces: [],
  });
});

// 插槽 slot 里的一个部件：名字和期望的大小可在测试中改变
const part = (slot: string, id: string, more: Partial<PanelPart> = {}): PanelPart =>
  reactive({ id, slot, name: id, el: markRaw(new FakeElement('div')) as unknown as HTMLElement, preferred: null, ...more }) as PanelPart;

// 加载外壳：parts 是面板里的部件；chosen 是面板指定各插槽使用的部件，look 是界面语言，均可在测试中改变；widths 是外壳请求过的面板宽度
async function load(t: TestContext, parts: readonly PanelPart[] = []) {
  const chosen = reactive<Record<string, string>>({});
  const look = reactive<{ locale: Locale }>({ locale: 'zh-Hans' });
  const root = new FakeElement('div');
  const logs: string[] = [];
  const widths: (number | undefined)[] = [];
  await loadPage(t, shell, {
    slot: { mount: render => render(root as unknown as HTMLElement) ?? (() => undefined) },
    panel: { parts: slot => parts.filter(p => p.slot === slot), selected: slot => chosen[slot] ?? null, resize: width => { widths.push(width); } },
    log: (text, level = 'info') => { logs.push(`${level} ${text}`); },
  }, { provided: { i18n: { get locale() { return look.locale; } } } });
  const slotEl = (name: string): FakeElement => root.all().find(e => e.attrs.get('data-slot') === name) ?? assert.fail(`没有插槽 ${name}`);
  return { root, chosen, look, logs, widths, slotEl };
}

test('经典外壳：带 data-slot 的元素和清单声明的插槽一一对应；候选栏、输入框、键区没有部件时显示缺件提示，随界面语言变化', async t => {
  const { root, look, slotEl } = await load(t);
  const slots = root.all().flatMap(e => e.attrs.get('data-slot') ?? []).sort();
  assert.deepEqual(slots, [...PANEL.slots].sort());
  const notices = (): unknown[] => slots.map(slot => [slot, slotEl(slot).byClass('fox-notice').map(e => e.textContent)]);
  for (const locale of LOCALES) {
    look.locale = locale;
    await nextTick();
    const text = TEXT[locale];
    assert.deepEqual(notices(), [['candidates', [text.candidates]], ['layout', [text.layout]], ['sidebutton', []], ['sidepage', []], ['textfield', [text.textfield]]], locale);
  }
});

test('经典外壳：有部件的插槽不显示缺件提示', async t => {
  const { root } = await load(t, [part('candidates', 'a.bar'), part('layout', 'a.d68')]);
  assert.deepEqual(root.byClass('fox-notice').map(e => [e.parentElement?.attrs.get('data-slot'), e.textContent]), [['textfield', '缺少输入框组件']]);
});

test('经典外壳的键区：插槽中有多个布局时显示面板指定的布局(未指定或指定的不存在时显示第一个)，其余隐藏', async t => {
  const layouts = [part('layout', 'a.d68'), part('layout', 'a.nine')];
  const { chosen } = await load(t, layouts);
  assert.deepEqual(layouts.map(p => p.el.hidden), [false, true]);
  for (const [id, shown] of [['a.nine', 'a.nine'], ['a.gone', 'a.d68'], ['a.d68', 'a.d68']] as const) {
    chosen['layout'] = id;
    await nextTick();
    assert.deepEqual(layouts.filter(p => !p.el.hidden).map(p => p.id), [shown], id);
  }
});

test('经典外壳的宽度：显示中的布局上报宽度时，键区插槽采用该宽度、面板宽度为其加上留白、间隔和右侧面板；未上报时恢复为清单宽度', async t => {
  // 清单的宽度下键区占 1018 像素
  assert.deepEqual([PAD, GAP, SIDE, panelWidth(1018), panelWidth(552)], [16, 10, 340, PANEL.width, 934]);
  const nine = part('layout', 'a.nine', { preferred: { width: 552 } });
  const { chosen, widths, slotEl } = await load(t, [part('layout', 'a.d68'), nine]);
  const { style } = slotEl('layout');
  assert.deepEqual([widths, style['width']], [[undefined], undefined]);
  chosen['layout'] = 'a.nine';
  await nextTick();
  assert.deepEqual([widths, style['width'], style['flex']], [[undefined, 934], '552px', '0 0 auto']);
  Object.assign(nine, { preferred: { width: 600 } });
  await nextTick();
  assert.deepEqual([widths.at(-1), style['width']], [panelWidth(600), '600px']);
  chosen['layout'] = 'a.d68';
  await nextTick();
  assert.deepEqual([widths.at(-1), style['width'], style['flex']], [undefined, undefined, undefined]);
});

test('经典外壳的样式：留白、间隔、右侧面板的宽度取自根元素上的变量，与计算面板宽度所用的数值一致', async t => {
  assert.deepEqual(FRAME_STYLE, { '--shell-pad': '16px', '--shell-gap': '10px', '--shell-side': '340px' });
  const { root } = await load(t);
  const { style } = root.byClass('shell')[0] ?? assert.fail('没有外壳');
  for (const [name, value] of Object.entries(FRAME_STYLE)) assert.equal(style[name], value, name);
  const rules = partRules('components/shell-classic/src/Shell.vue');
  assert.deepEqual(['padding', 'gap'].map(prop => styleOf(rules, inPart('div.shell'), prop)), ['var(--shell-pad)', 'var(--shell-gap)']);
  assert.equal(styleOf(rules, inPart('div.shell div.bottom'), 'gap'), 'var(--shell-gap)');
  assert.equal(styleOf(rules, inPart('div.shell div.bottom div.side'), 'width'), 'var(--shell-side)');
});

test('经典外壳的缺件提示：三个插槽、五种界面语言都有文字，互不相同', () => {
  assert.deepEqual(REQUIRED, ['candidates', 'textfield', 'layout']);
  const all = LOCALES.flatMap(lang => REQUIRED.map(slot => TEXT[lang][slot]));
  assert.ok(all.every(Boolean));
  assert.equal(new Set(all).size, LOCALES.length * REQUIRED.length);
});

test('侧栏页的页签：未选择时显示第一页，已选页面仍存在时显示该页，不存在时显示第一页；无任何页面时为空', () => {
  const ids = ['a.quick', 'a.numpad', 'a.symbols'];
  assert.equal(activePage(ids, ''), 'a.quick');
  assert.equal(activePage(ids, 'a.numpad'), 'a.numpad');
  assert.equal(activePage(ids, 'a.gone'), 'a.quick');
  assert.equal(activePage(['a.numpad'], 'a.quick'), 'a.numpad');
  assert.equal(activePage([], 'a.quick'), '');
});

test('侧栏页的页签图标：取得文件的文本；文件不存在时抛出，响应的正文不作为图标', async t => {
  t.mock.method(globalThis, 'fetch', (url: string) => Promise.resolve(url.endsWith('/icon.svg') ? new Response('<svg/>') : new Response('not found', { status: 404 })));
  assert.equal(await readIcon('fox://component/a.quick/icon.svg'), '<svg/>');
  await assert.rejects(readIcon('fox://component/a.quick/gone.svg'), { message: 'fox://component/a.quick/gone.svg 404' });
});

test('侧栏页：仅有一页时不显示页签；有多页时每页一个页签，按下后显示对应的页面，其余隐藏', async t => {
  const only = await load(t, [part('sidepage', 'a.quick')]);
  assert.deepEqual(only.root.byClass('tab'), []);

  const pages = [part('sidepage', 'a.quick', { name: '常用语' }), part('sidepage', 'a.numpad', { name: '数字' }), part('sidepage', 'a.symbols', { name: '符号' })];
  const { root } = await load(t, pages);
  const tabs = root.byClass('tab');
  const picked = (): unknown[] => [pages.map(p => p.el.hidden), tabs.map(e => e.classes.includes('on')), tabs.map(e => e.attrs.get('aria-pressed'))];
  assert.deepEqual(tabs.map(e => [e.attrs.get('aria-label'), e.textContent]), [['常用语', '常'], ['数字', '数'], ['符号', '符']]);
  assert.deepEqual(picked(), [[false, true, true], [true, false, false], ['true', 'false', 'false']]);
  tabs[2]?.fire('mousedown');
  await nextTick();
  assert.deepEqual(picked(), [[true, true, false], [false, false, true], ['false', 'false', 'true']]);
});

test('侧栏页的页签：声明了图标时显示图标；图标读取失败时显示名称的首字，记一行警告', async t => {
  t.mock.method(globalThis, 'fetch', (url: string) => Promise.resolve(url === 'fox://quick.svg' ? new Response('<svg/>') : new Response('', { status: 404 })));
  const { root, logs } = await load(t, [part('sidepage', 'a.quick', { icon: 'fox://quick.svg' }), part('sidepage', 'a.numpad', { name: '数字', icon: 'fox://gone.svg' })]);
  await new Promise(resolve => { setImmediate(resolve); });
  assert.deepEqual(root.byClass('tab').map(e => [e.byClass('icon').map(i => i.innerHTML), e.byClass('initial').map(i => i.textContent)]), [[['<svg/>'], []], [[], ['数']]]);
  assert.deepEqual(logs, ['warn cannot read the tab icon of a.numpad: fox://gone.svg 404']);
});

test('日夜切换按钮：名称随面板的深色变化，按下时请求切换为另一种；清单不依赖任何服务', async t => {
  const m = manifestOf('components/button-theme');
  assert.deepEqual([m.slot, m.requires], ['sidebutton', {}]);
  const look = reactive<{ dark: boolean; locale: Locale }>({ dark: false, locale: 'zh-Hans' });
  const root = new FakeElement('div');
  await loadPage(t, theme, {
    slot: { mount: render => render(root as unknown as HTMLElement) ?? (() => undefined) },
    panel: { get dark() { return look.dark; }, setDark: on => { look.dark = on; } },
  }, { provided: { i18n: { get locale() { return look.locale; } } } });
  const button = root.byClass('action')[0] ?? assert.fail('没有按钮');
  const { dark, light } = THEME_TEXT['zh-Hans'];
  assert.equal(button.attrs.get('aria-label'), dark);
  for (const [on, label] of [[true, light], [false, dark]] as const) {
    button.fire('mousedown');
    await nextTick();
    assert.deepEqual([look.dark, button.attrs.get('aria-label')], [on, label]);
  }
});
