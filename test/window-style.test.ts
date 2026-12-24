// 主窗口的公共样式(style.css)与 Naive UI 主题(theme.ts)：同一种颜色在两处的值相同，开关取主题的圆角；详情页一行的边线。
import test from 'node:test';
import assert from 'node:assert/strict';
import { darkTheme, NConfigProvider, NSwitch } from 'naive-ui';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { darkOverrides, themeOverrides } from '../src/renderer/theme.ts';
import { elements, inPart, partRules, read, rulesOf, styleOf } from './style-cascade.ts';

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

test('开关：带 round 的开关也取主题的圆角，各尺寸的底槽为 6px、按钮为 4px，日间、夜间相同', async () => {
  const rules = rulesOf(CSS);
  assert.equal(styleOf(rules, elements('div.n-switch.n-switch--round div.n-switch__rail'), 'border-radius'), 'var(--n-rail-border-radius)');
  assert.equal(styleOf(rules, elements('div.n-switch.n-switch--round div.n-switch__rail div.n-switch__button'), 'border-radius'), 'var(--n-button-border-radius)');
  for (const [theme, overrides] of [[null, themeOverrides], [darkTheme, darkOverrides]] as const) {
    for (const size of ['small', 'medium', 'large'] as const) {
      const html = await renderToString(createSSRApp({ render: () => h(NConfigProvider, { theme, themeOverrides: overrides }, () => h(NSwitch, { size })) }));
      assert.match(html, /n-switch--round/);
      assert.deepEqual(['rail', 'button'].map(part => new RegExp(`--n-${part}-border-radius:([^;]*)`).exec(html)?.[1]), ['6px', '4px'], size);
    }
  }
});

test('样式变量：强调色、语义色和选中行、成功徽标的底色在夜间另有取值', () => {
  for (const name of ['--accent', '--success', '--success-soft', '--warning', '--error', '--selected-bg']) {
    assert.ok(DAY[name], name);
    assert.notEqual(NIGHT[name], DAY[name], name);
  }
});

test('减少动态效果：公共样式关闭各组件的过渡，如状态栏的悬停卡片和更新下载的进度条', () => {
  const reduced = rulesOf(CSS, '(prefers-reduced-motion: reduce)');
  for (const [file, el] of [
    ['components/window-shell/src/StatusBar.vue', 'span.item span.card'], ['components/window-settings/src/UpdateDialog.vue', 'div.bar div.fill'],
  ] as const) {
    const own = partRules(file);
    assert.notEqual(styleOf(own, inPart(el), 'transition'), '', file);
    assert.equal(styleOf([...reduced, ...own], inPart(el), 'transition'), 'none', file);
  }
});

test('详情页的一行：末行下边有线，与设置行对齐的行相同；有未保存改动的行左侧为强调色竖条', () => {
  const rules = partRules('components/_shared/window/DetailRow.vue');
  for (const row of ['div.cfg', 'div.cfg.inset']) {
    assert.equal(styleOf(rules, inPart(row), 'border-bottom'), '', row);
    assert.equal(styleOf(rules, inPart(`${row}:last-child`), 'border-bottom'), '1px solid var(--line)', row);
  }
  assert.equal(styleOf(rules, inPart('div.cfg.inset.dirty'), 'border-left-color'), 'var(--accent)');
});
