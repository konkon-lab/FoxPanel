// 面板页面的公共样式与组件样式、皮肤之间的优先级：各元素最终采用的写法。
import test from 'node:test';
import assert from 'node:assert/strict';
import { elements, inPart, partRules, read, rulesOf, styleOf, type Element } from './style-cascade.ts';

const HOST = rulesOf(read('src/panel/style.css'));
const PANEL = elements('div#root.fox-panel.fox-theme');
const PART = [...PANEL, ...elements('div.fox-part')];
const LAYER = elements('div#overlay.fox-theme div.fox-layer');
const CANVAS = elements('div#root.fox-canvas.fox-theme');

test('展开的候选(弹层)：按钮的内边距、边框、字号和按下时的底色均取自候选栏组件', () => {
  const rules = [...HOST, ...partRules('components/candidates/src/More.vue')];
  const cand = [...LAYER, ...inPart('div.more.card div.grid button.cand')];
  assert.deepEqual([
    styleOf(rules, cand, 'padding'), styleOf(rules, cand, 'border'), styleOf(rules, cand, 'font-size', 'font'), styleOf(rules, cand, 'background'),
  ], ['0 16px', '1px solid var(--line)', '22px', 'transparent']);
  assert.equal(styleOf(rules, [...LAYER, ...inPart('div.more.card div.grid button.cand:active')], 'background'), 'var(--key)');
});

test('画布页面的根元素：铺满整页', () => {
  assert.deepEqual(['position', 'inset'].map(prop => styleOf(HOST, CANVAS, prop)), ['fixed', '0']);
});

test('按钮的默认外观：根组件和弹层里无边框、内边距和底色，写一个类即可覆盖；画布页面不带', () => {
  const rules = [...HOST, ...rulesOf('.mine { padding: 3px; background: red }')];
  for (const [name, root] of [['根组件', PART], ['弹层', LAYER]] as const) {
    const look = (el: string): string[] => ['padding', 'background', 'border'].map(p => styleOf(rules, [...root, ...elements(el)], p));
    assert.deepEqual(look('button'), ['0', 'transparent', '0'], name);
    assert.deepEqual(look('button.mine'), ['3px', 'red', '0'], name);
    // 公共类写在按钮上时不受默认外观影响
    assert.deepEqual(['background', 'border-radius'].map(p => styleOf(rules, [...root, ...elements('button.key')], p)), ['var(--key)', '6px'], name);
    assert.equal(styleOf(rules, [...root, ...elements('button.icon-btn')], 'color'), 'var(--text)', name);
  }
  assert.equal(styleOf(rules, [...CANVAS, ...elements('button')], 'padding'), '');
});

test('皮肤的 .fox-theme .key：在根组件和弹层里均改变按键的圆角，按下时的底色仍为公共样式的', () => {
  const rules = [...HOST, ...partRules('components/candidates/src/More.vue'), ...rulesOf(read('examples/skin-warm/skin.css'))];
  for (const [name, root] of [['根组件', PART], ['弹层', LAYER]] as const) {
    const key = (state: string): Element[] => [...root, ...inPart(`button.page.key${state}`)];
    assert.equal(styleOf(rules, key(''), 'border-radius'), '10px', name);
    assert.equal(styleOf(rules, key(':active'), 'background'), 'var(--key-down)', name);
  }
});

test('字体：元素自己的 lang 为简体、繁体、日文、韩文时用该语言的字体，根组件、弹层和画布页面里相同，与界面语言为该语言时的根元素一致；其他语言用外层的', () => {
  const fontOf = (chain: Element[]): string => styleOf(HOST, chain, 'font-family');
  const root = (lang: string): Element[] => elements('div#root.fox-panel.fox-theme', `[lang='${lang}']`);
  const FONTS = { 'zh-Hans': 'Noto Sans SC', 'zh-Hant': 'Noto Sans TC', ja: 'Noto Sans JP', ko: 'Noto Sans KR' };
  for (const [lang, font] of Object.entries(FONTS)) {
    assert.equal(fontOf(root(lang)).split(',')[0], `'${font}'`, lang);
    for (const [name, outer] of [['根组件', PART], ['弹层', LAYER], ['画布页面', CANVAS]] as const) {
      assert.equal(fontOf([...outer, ...elements('div.bar', `[lang='${lang}']`)]), fontOf(root(lang)), `${name} ${lang}`);
    }
  }
  assert.equal(fontOf(root('en')), fontOf(root('zh-Hans')));
  assert.equal(fontOf([...PART, ...elements('div.bar', "[lang='en']")]), '');
});

test('部件元素的尺寸：公共样式中各插槽的部件均填满插槽；经典外壳的侧栏按钮按内容大小，其余插槽不受影响', () => {
  const size = (rules: Parameters<typeof styleOf>[0], chain: Element[]): string[] => ['width', 'height'].map(p => styleOf(rules, chain, p));
  const shell = [...HOST, ...partRules('components/shell-classic/src/Shell.vue')];
  const side = [...PANEL, ...inPart('div.shell div.bottom div.side')];
  const button = [...side, ...inPart('div.rail div.buttons'), ...elements('div.fox-part.fox-sidebutton')];
  const page = [...side, ...inPart('div.page'), ...elements('div.fox-part.fox-sidepage')];
  assert.deepEqual(size(HOST, button), ['100%', '100%']);
  assert.deepEqual(size(shell, button), ['auto', 'auto']);
  assert.deepEqual(size(shell, page), ['100%', '100%']);
});

test('预装部件的按钮和键区：组件自己的样式优先于公共样式', () => {
  const BAR = 'components/candidates/src/Bar.vue';
  const QUICK = 'components/side-quick/src/Quick.vue';
  const RAIL = 'components/_shared/RailButton.vue';
  const SHELL = 'components/shell-classic/src/Shell.vue';
  // [文件, 元素, 属性, 采用的写法, 同时设置它的简写]
  const cases: [string, Element[], string, string, ...string[]][] = [
    [BAR, [...PART, ...inPart('div.bar.card div.row button.cand')], 'border', '1px solid var(--line)'],
    [BAR, [...PART, ...inPart('div.bar.card div.row button.cand')], 'font-size', '20px', 'font'],
    [BAR, [...PART, ...inPart('div.bar.card div.row button.cand.first')], 'border-color', 'transparent', 'border'],
    ['components/keys/src/Keys.vue', [...PART, ...inPart('div.keys.card')], 'flex', '0 0 auto'],
    [SHELL, [...PANEL, ...inPart('div.shell div.rail div.tabs button.tab')], 'color', 'var(--sub)'],
    [SHELL, [...PANEL, ...inPart('div.shell div.rail div.tabs button.tab.on')], 'color', 'var(--text)'],
    [SHELL, [...PANEL, ...inPart('div.shell div.rail div.tabs button.tab.on')], 'background', 'var(--track-on)'],
    [QUICK, [...PART, ...inPart('div.quick.card div.row button.switch')], 'padding', '2px'],
    [QUICK, [...PART, ...inPart('div.quick.card div.row button.switch')], 'background', 'var(--switch-off)'],
    [QUICK, [...PART, ...inPart('div.quick.card div.row button.switch.on')], 'background', 'var(--accent)'],
    [QUICK, [...PART, ...inPart('div.quick.card div.targets div.pair button.target')], 'border', '1px solid var(--line)'],
    [QUICK, [...PART, ...inPart('div.quick.card div.targets div.pair button.target.on')], 'border-color', 'transparent', 'border'],
    [QUICK, [...PART, ...inPart('div.quick.card div.targets div.pair button.target.on')], 'background', 'var(--accent-soft)'],
    [QUICK, [...PART, ...inPart('div.quick.card div.targets div.pair button.target.on')], 'color', 'var(--accent)'],
    [QUICK, [...PART, ...inPart('div.quick.card div.targets div.pair button.target.on:active')], 'background', 'var(--key)'],
    [QUICK, [...PART, ...inPart('div.quick.card button.wide')], 'border', '1px solid var(--line)'],
    [QUICK, [...PART, ...inPart('div.quick.card button.wide:active')], 'background', 'var(--key)'],
    [RAIL, [...PART, ...inPart('button.action')], 'flex', '0 0 auto'],
    [RAIL, [...PART, ...inPart('button.action')], 'color', 'var(--sub)'],
    [RAIL, [...PART, ...inPart('button.action:active')], 'background', 'var(--key)'],
  ];
  for (const [file, chain, prop, value, ...wider] of cases) {
    assert.equal(styleOf([...HOST, ...partRules(file)], chain, prop, ...wider), value, `${file} ${prop} ${value}`);
  }
});
