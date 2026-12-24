// 主窗口外壳：侧栏的收起状态存在组件数据里，读取和保存失败时不影响显示；状态栏里灯和状态文字的颜色。
import test, { beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { collapsed, keepCollapsed } from '../components/window-shell/src/collapsed.ts';
import { loadWindow } from './component-context.ts';
import { inPart, partRules, styleOf } from './style-cascade.ts';
import { settle, storedParts } from './window-context.ts';

// 在组件里保持侧栏的收起状态；saved 是组件数据里保存过的值，fail 是失败的操作
async function keep(t: TestContext, saved?: unknown, fail?: 'get' | 'set') {
  const { parts, data, logs } = storedParts(new Map(saved === undefined ? [] : [['collapsed', saved]]), fail);
  const { unload } = await loadWindow(t, { apply: keepCollapsed }, parts);
  return { data, logs, unload };
}

beforeEach(() => { collapsed.value = true; });

test('状态栏：灯按状态填底色；悬停卡片的状态文字按状态取语义色，没有底色', () => {
  const rules = partRules('components/window-shell/src/StatusBar.vue');
  const head = 'footer.status-bar span.item span.card span.head';
  const expected = { ok: ['var(--dot-ok)', 'var(--success)'], wait: ['var(--dot-wait)', 'var(--warning)'], idle: ['var(--dot-idle)', 'var(--text-secondary)'] };
  for (const [led, [fill, color]] of Object.entries(expected)) {
    assert.equal(styleOf(rules, inPart(`${head} i.led.${led}`), 'background'), fill);
    const state = inPart(`${head} span.state.${led}`);
    assert.deepEqual([styleOf(rules, state, 'color'), styleOf(rules, state, 'background')], [color, '']);
  }
});

test('侧栏收起：没有保存过、保存的不是开关时收起，保存过时沿用', async t => {
  for (const [saved, shown] of [[undefined, true], ['no', true], [true, true], [false, false]] as const) {
    collapsed.value = true;
    const { unload } = await keep(t, saved);
    assert.equal(collapsed.value, shown, String(saved));
    await unload();
  }
});

test('侧栏收起：改变后保存，卸载后不再保存', async t => {
  const r = await keep(t);
  await settle();
  assert.equal(r.data.size, 0);
  collapsed.value = false;
  await settle();
  assert.equal(r.data.get('collapsed'), false);
  await r.unload();
  collapsed.value = true;
  await settle();
  assert.equal(r.data.get('collapsed'), false);
  assert.deepEqual(r.logs, []);
});

test('侧栏收起：读取或保存失败时各记一行警告，仍能收起和展开', async t => {
  const get = await keep(t, false, 'get');
  assert.equal(collapsed.value, true);
  assert.deepEqual(get.logs, ['[warn] sidebar state load failed: busy']);
  collapsed.value = false;
  await settle();
  assert.equal(get.data.get('collapsed'), false);
  await get.unload();

  collapsed.value = true;
  const set = await keep(t, undefined, 'set');
  collapsed.value = false;
  await settle();
  assert.equal(collapsed.value, false);
  assert.deepEqual(set.logs, ['[warn] sidebar state save failed: full']);
});
