// 面板页面的公共样式与组件样式、皮肤之间的优先级：按层叠规则(优先级相同时后加载的生效)算出一个元素最终采用的写法。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compileStyle, parse } from 'vue/compiler-sfc';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');

interface Decl { type: string; prop: string; value: string; important?: boolean }
interface Rule { selectors: string[]; decls: Decl[] }
// 一个元素：标签名和它满足的各个简单选择器(#id、.类、:状态、[属性])
interface Element { tag: string; traits: ReadonlySet<string> }

// 组件的样式编译后，组件里的元素都带这个属性
const SCOPE = 'data-v-part';

// 样式文字中的各条规则，不含 @keyframes 里的
function rulesOf(source: string): Rule[] {
  const rules: Rule[] = [];
  const { errors } = compileStyle({
    source, filename: 'style.css', id: SCOPE, scoped: false,
    postcssPlugins: [{
      postcssPlugin: 'collect',
      Rule(rule: { selectors: string[]; nodes: Decl[]; parent: { type: string } }) {
        if (rule.parent.type === 'root') rules.push({ selectors: rule.selectors, decls: rule.nodes.filter(n => n.type === 'decl') });
      },
    }],
  });
  assert.deepEqual(errors, []);
  return rules;
}

// 一个 .vue 的样式(带 scoped 的属性选择器)
function partRules(file: string): Rule[] {
  const { descriptor } = parse(read(file), { filename: file });
  return descriptor.styles.flatMap(s => rulesOf(compileStyle({ source: s.content, filename: file, id: SCOPE, scoped: s.scoped ?? false }).code));
}

const SIMPLE = /:(where|is)\(([^()]*)\)|::?[\w-]+|\[[^\]]+\]|[.#]?[\w-]+/g;

// 优先级：id、类(含属性和状态)、元素各占三位
function weightOf(selector: string): number {
  let sum = 0;
  for (const [text, fn, args = ''] of selector.matchAll(SIMPLE)) {
    if (fn === 'is') sum += Math.max(...args.split(',').map(weightOf));
    else if (!fn) sum += text.startsWith('#') ? 1e6 : /^(?:[.[]|:(?!:))/.test(text) ? 1e3 : 1;
  }
  return sum;
}

const fits = (compound: string, el: Element): boolean => [...compound.matchAll(SIMPLE)].every(([text, fn, args = '']) =>
  (fn ? args.split(',').some(a => fits(a, el)) : /^\w/.test(text) ? text === el.tag : el.traits.has(text)));

// 选择器(按后代和直接子元素拆开)是否选中 chain 的最后一个元素
function selects(parts: readonly string[], chain: readonly Element[]): boolean {
  const last = parts.at(-1);
  if (last === undefined) return true;
  const el = chain.at(-1);
  if (!el || !fits(last, el)) return false;
  const rest = parts.slice(0, -1);
  const above = chain.slice(0, -1);
  if (rest.at(-1) === '>') return selects(rest.slice(0, -1), above);
  return !rest.length || above.some((_, i) => selects(rest, above.slice(0, i + 1)));
}

// 「标签.类:状态」的一串，由外到内
const elements = (text: string, ...traits: string[]): Element[] => text.split(' ').map(one => {
  const [tag = '', ...own] = one.split(/(?=[.#:])/);
  return { tag, traits: new Set([...own, ...traits]) };
});
const inPart = (text: string): Element[] => elements(text, `[${SCOPE}]`);

// 元素上属性 prop 采用的写法；wider 是同时设置它的简写
function styleOf(rules: readonly Rule[], chain: readonly Element[], prop: string, ...wider: string[]): string {
  let best = { rank: -1, value: '' };
  for (const { selectors, decls } of rules) {
    const weights = selectors.filter(s => selects(s.replace(/,\s+/g, ',').split(/\s+/), chain)).map(weightOf);
    if (!weights.length) continue;
    for (const d of decls) {
      if (d.prop !== prop && !wider.includes(d.prop)) continue;
      const rank = Math.max(...weights) + (d.important ? 1e9 : 0);
      if (rank >= best.rank) best = { rank, value: d.value };
    }
  }
  return best.value;
}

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
