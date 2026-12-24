// 主窗口的公共样式(style.css)与 Naive UI 主题(theme.ts)：同一种颜色在两处的值相同。
import test from 'node:test';
import assert from 'node:assert/strict';
import { darkOverrides, themeOverrides } from '../src/renderer/theme.ts';
import { read, rulesOf } from './style-cascade.ts';

const CSS = read('src/renderer/style.css');
// :root 上定义的变量：media 为空时是日间的，否则是该条件下覆盖的
const variables = (media?: string): Record<string, string> => Object.fromEntries(rulesOf(CSS, media)
  .filter(r => r.selectors.includes(':root')).flatMap(r => r.decls.map(d => [d.prop, d.value] as const)));
const DAY = variables();
const NIGHT = { ...DAY, ...variables('(prefers-color-scheme: dark)') };

// 主题的颜色 → 变量名
const SAME = {
  primaryColor: '--accent', successColor: '--success', warningColor: '--warning', errorColor: '--error',
  textColorBase: '--text', textColor1: '--text', textColor2: '--text', textColor3: '--text-secondary',
  bodyColor: '--canvas', cardColor: '--surface', borderRadius: '--radius',
} as const;

test('主题与样式变量：强调色、语义色、文字、表面和圆角在日间、夜间均相同，夜间的边线也相同', () => {
  for (const [name, theme, vars, pairs] of [
    ['日间', themeOverrides, DAY, SAME],
    ['夜间', darkOverrides, NIGHT, { ...SAME, modalColor: '--surface', borderColor: '--control-border' }],
  ] as const) {
    const common: Readonly<Record<string, unknown>> = theme.common ?? {};
    for (const [key, variable] of Object.entries(pairs)) {
      assert.ok(vars[variable], `${name}缺少 ${variable}`);
      assert.equal(common[key], vars[variable], `${name} ${key} / ${variable}`);
    }
  }
});

test('样式变量：强调色、语义色和选中行、成功徽标的底色在夜间另有取值', () => {
  for (const name of ['--accent', '--success', '--success-soft', '--warning', '--error', '--selected-bg']) {
    assert.ok(DAY[name], name);
    assert.notEqual(NIGHT[name], DAY[name], name);
  }
});
