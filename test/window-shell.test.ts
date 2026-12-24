// 主窗口外壳：侧栏的收起状态存在组件数据里，读取和保存失败时不影响显示；状态栏里灯和状态文字的颜色。
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { nextTick } from 'vue';
import type { StorageService, WindowContext } from '@konkon-lab/foxpanel-sdk';
import { collapsed, keepCollapsed } from '../components/window-shell/src/collapsed.ts';
import { inPart, partRules, styleOf } from './style-cascade.ts';

interface Rig {
  ctx: WindowContext;
  data: Map<string, unknown>;   // 组件数据
  logs: string[];
  dispose: () => void;          // 卸载组件
}

function rig(saved?: unknown, fail?: 'get' | 'set'): Rig {
  const data = new Map<string, unknown>(saved === undefined ? [] : [['collapsed', saved]]);
  const logs: string[] = [];
  const undo: (() => void)[] = [];
  const storage: StorageService = {
    get: key => (fail === 'get' ? Promise.reject(new Error('busy')) : Promise.resolve((data.get(key) ?? null) as never)),
    set: (key, value) => {
      if (fail === 'set') return Promise.reject(new Error('full'));
      data.set(key, value);
      return Promise.resolve();
    },
    delete: () => Promise.resolve(),
  };
  const ctx = {
    storage,
    log: (text: string, level?: string) => { logs.push(`[${level ?? 'info'}] ${text}`); },
    effect: (fn: () => () => void) => { undo.push(fn()); },
  };
  return { ctx: ctx as unknown as WindowContext, data, logs, dispose: () => { for (const f of undo) f(); } };
}

// 等监听和保存的 promise 都处理完
async function settle(): Promise<void> {
  await nextTick();
  await new Promise<void>(r => setImmediate(r));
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

test('侧栏收起：没有保存过、保存的不是开关时收起，保存过时沿用', async () => {
  for (const [saved, shown] of [[undefined, true], ['no', true], [true, true], [false, false]] as const) {
    collapsed.value = true;
    const r = rig(saved);
    await keepCollapsed(r.ctx);
    assert.equal(collapsed.value, shown, String(saved));
    r.dispose();
  }
});

test('侧栏收起：改变后保存，卸载后不再保存', async () => {
  const r = rig();
  await keepCollapsed(r.ctx);
  await settle();
  assert.equal(r.data.size, 0);
  collapsed.value = false;
  await settle();
  assert.equal(r.data.get('collapsed'), false);
  r.dispose();
  collapsed.value = true;
  await settle();
  assert.equal(r.data.get('collapsed'), false);
  assert.deepEqual(r.logs, []);
});

test('侧栏收起：读取或保存失败时各记一行警告，仍能收起和展开', async () => {
  const get = rig(false, 'get');
  await keepCollapsed(get.ctx);
  assert.equal(collapsed.value, true);
  assert.deepEqual(get.logs, ['[warn] sidebar state load failed: busy']);
  collapsed.value = false;
  await settle();
  assert.equal(get.data.get('collapsed'), false);
  get.dispose();

  collapsed.value = true;
  const set = rig(undefined, 'set');
  await keepCollapsed(set.ctx);
  collapsed.value = false;
  await settle();
  assert.equal(collapsed.value, false);
  assert.deepEqual(set.logs, ['[warn] sidebar state save failed: full']);
  set.dispose();
});
