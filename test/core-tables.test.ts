// 页面组件之间的登记表：一个组件建表、经自己的服务交出，另一个组件往里登记。登记方保存设置后会重新加载，
// 这期间表里的内容不中断，画在页面上的那一块不重新挂载(正在编辑的草稿保留)；提供表的组件重新加载时同样如此。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component, type Ref } from 'vue';
import type { WindowTable } from '@konkon-lab/foxpanel-sdk';
import type { CodeComponent } from '../src/shared/public/fox.ts';

const mod = (body: string): string => `data:text/javascript,${encodeURIComponent(body)}`;

// x.host：建一张表，经服务 parts 交出
const HOST = mod(`export default { name: 'host', apply(ctx, config) {
  ctx.provide('parts', { get table() { return globalThis.__parts.table(); } });
  globalThis.__parts.loaded.push('host' + config.n);
} }`);
// x.early：排在提供方前面，有服务时登记一项
const EARLY = mod(`export default { name: 'early', apply(ctx, config) {
  ctx.inject(['parts'], sub => { sub.window.add(sub.parts.table, { component: globalThis.__parts.Early, order: 5 }); });
} }`);
// x.draft：带草稿的一项，和顺序更靠前的一项；第三项登记后立即撤销，第四项不合格
const DRAFT = mod(`export default { name: 'draft', apply(ctx, config) {
  const w = globalThis.__parts;
  ctx.inject(['parts'], sub => {
    sub.window.add(sub.parts.table, { component: w.Draft, order: 0, area: 'left' });
    sub.window.add(sub.parts.table, { component: w.First, order: -10 });
    sub.window.add(sub.parts.table, { component: w.Gone })();
    sub.window.add(sub.parts.table, {});
    sub.window.add({ entries: [] }, { component: w.Gone });
    w.loaded.push('draft' + config.n);
  });
} }`);

// x.page：整个插件等服务 parts，加载时注册一个页面；服务重新提供时插件再运行一次
const PAGE = mod(`export default { name: 'page', inject: ['parts'], apply(ctx) {
  ctx.window.page({ id: 'p', title: 'P', icon: {}, component: {} });
  globalThis.__parts.pageRuns++;
} }`);

const logs: string[] = [];
let reloads = 0;
let pushPlan: (plan: CodeComponent[]) => void = () => undefined;
const n = { host: 0, draft: 0 };
const comp = (id: string, url: string, config: Record<string, unknown> = {}): CodeComponent => ({ id, name: id, config, url });
const plan = (): CodeComponent[] => [comp('x.early', EARLY), comp('x.draft', DRAFT, { n: n.draft }), comp('x.host', HOST, { n: n.host }), comp('x.page', PAGE)];

Object.assign(globalThis, {
  window: { fox: {
    logWrite: (source: string, text: string, level?: string): void => { logs.push(`${source} [${level ?? 'info'}] ${text}`); },
    busSend: (): void => undefined,
    onBus: (): void => undefined,
    stateList: (): Promise<unknown> => Promise.resolve({}),
    onState: (): void => undefined,
    onWindowPlan: (fn: (p: CodeComponent[]) => void): void => { pushPlan = fn; },
    windowPlan: (): Promise<CodeComponent[]> => Promise.resolve(plan()),
  } },
  location: { reload: (): void => { reloads++; } },
});

// windows.ts 加载时就读 window.fox：在上面的假对象放好之后导入
const { startWindows, windows } = await import('../src/renderer/windows.ts');
const { createTable } = await import('../src/renderer/table.ts');

// 带草稿的一块：挂载、卸载的次数，和当前这一块的草稿
const life = { mounted: 0, unmounted: 0, draft: null as Ref<string> | null };
const Draft = defineComponent(() => {
  const text = ref('');
  onMounted(() => { life.mounted++; life.draft = text; });
  onBeforeUnmount(() => { life.unmounted++; });
  return () => h('p', text.value);
});
const plain = (): Component => defineComponent(() => () => h('p'));
const parts = { Draft, First: plain(), Early: plain(), Gone: plain(), loaded: [] as string[], pageRuns: 0, table: (): WindowTable => table };
const table = createTable();
Object.assign(globalThis, { __parts: parts });

const listed = (): string[] => table.entries.map(e => `${e.owner}:${e.order}${e.area && `:${e.area}`}`);
const ALL = ['x.draft:-10', 'x.draft:0:left', 'x.early:5'];
// 表的内容每次变化时的样子(同步记录，不漏掉中间状态)
const seen: string[][] = [];
watch(() => table.entries, () => { seen.push(listed()); }, { flush: 'sync' });

// 不画任何东西的渲染器：只看组件的挂载和卸载
const { render } = createRenderer<object, object>({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}), setText: () => undefined, setElementText: () => undefined,
  insert: () => undefined, remove: () => undefined, parentNode: () => ({}), nextSibling: () => null, patchProp: () => undefined,
});

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (cond()) return;
    await new Promise<void>(r => setTimeout(r, 5));
  }
  assert.fail(`等不到：${what}`);
}
// 推一份只有一个组件的设置变了的计划，等它重新加载完、页面重绘完
async function reload(id: 'host' | 'draft'): Promise<void> {
  n[id]++;
  seen.length = 0;
  pushPlan(plan());
  await until(() => parts.loaded.includes(`${id}${n[id]}`), `${id} 第 ${n[id]} 次加载`);
  await new Promise<void>(r => setTimeout(r, 20));
  await nextTick();
}

test('登记表：经服务登记的各项按 order、再按组件顺序排；撤销的、不合格的、不是宿主建的表的不在里面', async () => {
  await startWindows();
  await until(() => table.entries.length === 3, '三项登记');
  assert.deepEqual(listed(), ALL);
  assert.deepEqual(logs, ['x.draft [warn] invalid registration', 'x.draft [warn] invalid registration']);
  render(h({ render: () => table.entries.map((e, i) => h(e.component as Component, { key: i })) }), {});
  assert.equal(life.mounted, 1);
});

test('登记表：登记方重新加载时，表里始终有它的各项，画着的那一块不重新挂载，草稿保留', async () => {
  const draft = life.draft;
  assert.ok(draft);
  draft.value = '没保存的描述';
  for (let i = 0; i < 2; i++) {
    await reload('draft');
    assert.deepEqual(listed(), ALL);
    assert.ok(seen.every(s => s.includes('x.draft:0:left')), JSON.stringify(seen));
  }
  assert.deepEqual([life.mounted, life.unmounted], [1, 0]);
  assert.equal(life.draft?.value, '没保存的描述');
});

test('登记表：提供表的组件重新加载时，各项不中断也不重复', async () => {
  for (let i = 0; i < 2; i++) {
    parts.loaded.length = 0;
    await reload('host');
    await until(() => parts.loaded.includes(`draft${n.draft}`), '登记方再次取得服务');
    await new Promise<void>(r => setTimeout(r, 20));
    assert.deepEqual(listed(), ALL);
    // 登记后立即撤销的那一项会短暂出现，其余各项始终恰好一份
    assert.ok(seen.every(s => ALL.every(x => s.filter(y => y === x).length === 1)), JSON.stringify(seen));
  }
  assert.deepEqual([life.mounted, life.unmounted], [1, 0]);
  assert.equal(life.draft?.value, '没保存的描述');
  assert.equal(reloads, 0);
});

test('登记表：插件随服务再次运行时登记同一个页面，替换原来的，不写警告', () => {
  assert.equal(parts.pageRuns, 3);
  assert.deepEqual(windows.pages.map(p => `${p.id}@${p.owner}`), ['p@x.page']);
  assert.ok(!logs.some(l => l.includes('already taken')), logs.join('\n'));
});
