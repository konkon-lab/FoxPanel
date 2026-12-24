// 测试的辅助模块：读入样式，按层叠规则(优先级相同时后加载的生效)算出一个元素最终采用的写法。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compileStyle, parse } from 'vue/compiler-sfc';

const ROOT = path.resolve(import.meta.dirname, '..');
// 仓库里的一个文件的文字
export const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');

interface Decl { type: string; prop: string; value: string; important?: boolean }
interface Rule { selectors: string[]; decls: Decl[] }
// 一个元素：标签名和它满足的各个简单选择器(#id、.类、:状态、[属性])
export interface Element { tag: string; traits: ReadonlySet<string> }

// 组件的样式编译后，组件里的元素都带这个属性
const SCOPE = 'data-v-part';

// 样式文字中的各条规则：media 为空时取最外层的，否则取该条件的 @media 里的；不含 @keyframes 里的
export function rulesOf(source: string, media = ''): Rule[] {
  const rules: Rule[] = [];
  const { errors } = compileStyle({
    source, filename: 'style.css', id: SCOPE, scoped: false,
    postcssPlugins: [{
      postcssPlugin: 'collect',
      Rule(rule: { selectors: string[]; nodes: Decl[]; parent: { type: 'root' } | { type: 'atrule'; name: string; params: string } }) {
        const { parent } = rule;
        if (media ? parent.type === 'atrule' && parent.name === 'media' && parent.params === media : parent.type === 'root') {
          rules.push({ selectors: rule.selectors, decls: rule.nodes.filter(n => n.type === 'decl') });
        }
      },
    }],
  });
  assert.deepEqual(errors, []);
  return rules;
}

// 一个 .vue 的样式(带 scoped 的属性选择器)
export function partRules(file: string): Rule[] {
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

// 「标签.类:状态」的一串，由外到内；inPart 是组件自己的元素
export const elements = (text: string, ...traits: string[]): Element[] => text.split(' ').map(one => {
  const [tag = '', ...own] = one.split(/(?=[.#:])/);
  return { tag, traits: new Set([...own, ...traits]) };
});
export const inPart = (text: string): Element[] => elements(text, `[${SCOPE}]`);

// 元素上属性 prop 采用的写法，没有设置时为空串；wider 是同时设置它的简写
export function styleOf(rules: readonly Rule[], chain: readonly Element[], prop: string, ...wider: string[]): string {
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
