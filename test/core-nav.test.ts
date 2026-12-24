// 主窗口宿主的跳转：当前页面和页面里的位置。页面取自登记表，位置只按文字保存和比较；离开检查可以暂缓跳转。
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CodeComponent } from '../src/shared/public/fox.ts';
import { until } from './wait.ts';

const mod = (body: string): string => `data:text/javascript,${encodeURIComponent(body)}`;
// 注册一个页面 id 为 config.page 的组件；加载次数记在 globalThis.__loads
const PAGE = mod(`export default { name: 'page', apply(ctx, config) {
  ctx.window.page({ id: config.page, title: config.page, icon: {}, component: {}, order: config.order });
  globalThis.__loads++;
} }`);

const comp = (id: string, order: number, n = 0): CodeComponent => ({ id: `x.${id}`, name: id, config: { page: id, order, n }, url: PAGE });
const FIRST = comp('first', 0);
const LIST = comp('list', 1);
const LAST = comp('last', 2);

let pushPlan: (plan: CodeComponent[]) => void = () => undefined;
let reloads = 0;
const loads = (): number => (globalThis as { __loads?: number }).__loads ?? 0;
Object.assign(globalThis, {
  __loads: 0,
  window: { fox: {
    logWrite: (source: string, text: string): void => { assert.fail(`${source} ${text}`); },
    busSend: (): void => undefined,
    onBus: (): void => undefined,
    stateList: (): Promise<unknown> => Promise.resolve({}),
    onState: (): void => undefined,
    onWindowPlan: (fn: (p: CodeComponent[]) => void): void => { pushPlan = fn; },
    windowPlan: (): Promise<CodeComponent[]> => Promise.resolve([LAST, LIST, FIRST]),
  } },
  location: { reload: (): void => { reloads++; } },
});

// windows.ts 加载时就读 window.fox：在上面的假对象放好之后导入
const { beforeNavigate, nav, openPage } = await import('../src/renderer/nav.ts');
const { startWindows, windows } = await import('../src/renderer/windows.ts');

const at = (): [string, string | null] => [nav.page, nav.at];
const undo: (() => void)[] = [];
afterEach(() => {
  while (undo.length) undo.pop()?.();
});

// 登记一个只记录、不放行的离开检查：asked 是收到的目标，last 是最近一次的放行函数
function hold(): { asked: [string, string | null][]; last(): void } {
  const asked: [string, string | null][] = [];
  let go: () => void = () => assert.fail('没有收到检查');
  undo.push(beforeNavigate((next, proceed) => {
    asked.push([next.page, next.at]);
    go = proceed;
  }));
  return { asked, last: () => go() };
}

// 推一份计划，等它让组件重新加载 count 次
async function reload(plan: CodeComponent[], count: number): Promise<void> {
  const want = loads() + count;
  pushPlan(plan);
  await until(() => loads() >= want, () => `加载 ${want} 次，已加载 ${loads()} 次`);
  await new Promise<void>(r => setTimeout(r, 20));
  assert.equal(loads(), want);
}

test('跳转：没有登记页面时页面为空；起始页是登记表的第一个页面', async () => {
  assert.deepEqual(at(), ['', null]);
  await startWindows();
  assert.deepEqual(windows.pages.map(p => p.id), ['first', 'list', 'last']);
  assert.deepEqual(at(), ['first', null]);
});

test('跳转：切到一个页面和它里面的位置；切走再回来时位置保留，写 null 时清除', () => {
  openPage('list', 'one');
  assert.deepEqual(at(), ['list', 'one']);
  nav.page = 'last';
  assert.deepEqual(at(), ['last', null]);
  nav.page = 'list';
  assert.deepEqual(at(), ['list', 'one']);
  openPage('list', null);
  assert.deepEqual(at(), ['list', null]);
  openPage('list');
  assert.deepEqual(at(), ['list', null]);
});

test('跳转：没有登记的页面抛出，停留在原处', () => {
  openPage('list', 'one');
  assert.throws(() => openPage('nowhere'), /^Error: page nowhere is not registered$/);
  assert.throws(() => { nav.page = 'nowhere'; });
  assert.deepEqual(at(), ['list', 'one']);
});

test('离开检查：目标交给检查，放行后才跳转；目标就是当前位置时不检查；撤销后直接跳转', () => {
  openPage('list', 'one');
  const guard = hold();
  openPage('list', 'one');
  nav.page = 'list';
  assert.deepEqual(guard.asked, []);
  openPage('list', 'two');
  nav.page = 'last';
  assert.deepEqual(guard.asked, [['list', 'two'], ['last', null]]);
  assert.deepEqual(at(), ['list', 'one']);
  guard.last();
  assert.deepEqual(at(), ['last', null]);

  undo.pop()?.();
  openPage('list', 'one');
  assert.deepEqual(at(), ['list', 'one']);
});

test('离开检查：检查已换、位置已变时，过期的放行不再执行', () => {
  openPage('list', 'one');
  const old = hold();
  openPage('last');
  const fresh = hold();
  old.last();
  assert.deepEqual(at(), ['list', 'one']);

  openPage('list', 'two');
  const stale = fresh.last;
  undo.pop()?.();
  openPage('first');
  stale();
  assert.deepEqual(at(), ['first', null]);
});

test('离开检查：等待确认期间页面组件重新加载(登记表整批替换)，放行仍有效', async () => {
  openPage('list', 'one');
  const guard = hold();
  openPage('last');
  const before = windows.pages.find(p => p.id === 'list');
  await reload([LAST, comp('list', 1, 1), FIRST], 1);
  assert.notEqual(windows.pages.find(p => p.id === 'list'), before);
  assert.deepEqual(at(), ['list', 'one']);
  guard.last();
  assert.deepEqual(at(), ['last', null]);
  assert.equal(reloads, 0);
});
