import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANVAS_PAGES_MAX, CANVAS_PER_OWNER, canvasShape, HELD_MAX, LINGER_MS, PANEL_PAGES_MAX, PanelPages, pageSize, parseInput, planIds, toInputEvents,
  type PanelHost, type PanelSpec, type SharedFrame,
} from '../src/main/panels.ts';
import { canvasId, isCanvasEntry, SIGNAL_MAX, type KindOf, type Received, type ToProcess } from '../src/shared/host-protocol.ts';
import type { PanelInfo, PanelMode } from '../src/shared/public/main.ts';
import { PAGE_IPC, type CanvasPlan, type PageSize, type PanelPagePlan, type PanelPlan } from '../src/shared/types.ts';
import type { ToRuntime } from '../src/shared/xr-thread.ts';
import { FakeWindow } from './fake-page-window.ts';

// 假的组件进程：记下发给它的消息；ids 是它里面的组件
class FakeHost implements PanelHost {
  pid: number | undefined;
  readonly ids: Set<string>;
  readonly sent: ToProcess[] = [];

  constructor(pid: number | undefined, ids: string[]) {
    this.pid = pid;
    this.ids = new Set(ids);
  }

  post(m: ToProcess): void { this.sent.push(m); }
  runs(id: string): boolean { return this.ids.has(id); }

  // 取走已经收到的消息
  take(): ToProcess[] {
    return this.sent.splice(0);
  }
}

// 页面绘制的一帧：released 记录释放次数
interface FakeFrame extends SharedFrame {
  released: number;
}
function frameOf(handle: bigint | null, widgetType = 'frame', width = 480, height = 200): FakeFrame {
  const nt = Buffer.alloc(8);
  if (handle !== null) nt.writeBigUInt64LE(handle);
  const f: FakeFrame = {
    released: 0,
    release: () => { f.released++; },
    textureInfo: { widgetType, codedSize: { width, height }, handle: handle === null ? {} : { ntHandle: nt } },
  };
  return f;
}

const DISPLAY = 'a.vr';   // 生效的显示方组件

const infoOf = (id: string, over: Partial<PanelInfo> = {}): PanelInfo => ({
  id, name: id, width: 480, height: 200, scale: 1, fps: 30, meters: 0.5, minMeters: 0.1, maxMeters: 2,
  anchor: 'world', spawn: 'front', glance: false, keep: false, pieces: [], ...over,
});

const planOf = (id: string, over: Partial<PanelPlan> = {}): PanelPlan => ({
  kind: 'panel', id, root: { id, name: id, config: {}, url: `fox://component/${id}/panel.js?t=1` },
  parts: {}, services: [], remotes: [], skin: null, sound: false, focusable: true, pieced: false, ...over,
});

const specOf = (id: string, info: Partial<PanelInfo> = {}, plan: Partial<PanelPlan> = {}): PanelSpec => ({ info: infoOf(id, info), plan: planOf(id, plan) });

interface Timer {
  fn: () => void;
  ms: number;
  cancelled: boolean;
}

interface Rig {
  pages: PanelPages;
  windows: FakeWindow[];                     // 建过的窗口，按建的先后
  timers: Timer[];                           // 起过的计时
  logs: string[];                            // 「级别 来源: 内容」
  adopted: [number, string, string[]][];     // 登记成面板页面的：页面、面板 id、能用的组件 id
  canvased: [number, CanvasPlan][];          // 登记成画布页面的：页面、它的计划
  canvases: Map<string, CanvasPlan>;         // 画布页面的 id → 其加载计划；不存在的无法打开
  dropped: number[];                         // 注销的页面
  trail: string[];                           // 登记和注销各发生在窗口的哪些操作之后：「adopt 页面: 操作,…」「dropped 页面: 操作,…」
  restarted: number[];                       // 报了重新加载的页面
  lists: string[][];                         // 通知出去的面板目录(各项的 id)
  runtime: ToRuntime[];                      // 交给 VR 运行时的消息
  native: { calls: string[]; process: bigint | null; copied: bigint | null; fail: string };   // 句柄操作：记下调用；process = 打开进程的结果，copied = 复制的结果，fail 不空时复制抛这个错
  state: { display: string | undefined; failed: number; adoptError: string; windowError: string; dropError: string; now: number };
  // 以 host 的身份发一条消息
  say(host: FakeHost, m: Received<KindOf<'pages'>>): void;
  // 使 host 中的显示方打开一块面板，返回该面板当前的窗口
  open(host: FakeHost, id: string, mode?: PanelMode): FakeWindow;
}

function rig(specs: PanelSpec[] = [specOf('a.clock')]): Rig {
  const windows: FakeWindow[] = [];
  const timers: Timer[] = [];
  const logs: string[] = [];
  const adopted: Rig['adopted'] = [];
  const canvased: Rig['canvased'] = [];
  const canvases: Rig['canvases'] = new Map();
  const dropped: number[] = [];
  const trail: string[] = [];
  const done = (page: number): string => windows.find(w => w.id === page)?.calls.join(',') ?? '';
  const restarted: number[] = [];
  const lists: string[][] = [];
  const runtime: ToRuntime[] = [];
  const native: Rig['native'] = { calls: [], process: 700n, copied: 4242n, fail: '' };
  const state: Rig['state'] = { display: DISPLAY, failed: 0, adoptError: '', windowError: '', dropError: '', now: 1_000_000 };
  const pages = new PanelPages({
    display: () => state.display,
    canvas: (component, entry) => canvases.get(canvasId(component, entry)) ?? null,
    createWindow: (spec, events) => {
      if (state.windowError) throw new Error(state.windowError);
      const w = new FakeWindow(100 + windows.length, spec, events);
      windows.push(w);
      return w;
    },
    adopt: (page, plan) => {
      if (state.adoptError) throw new Error(state.adoptError);
      if (plan.kind === 'panel') adopted.push([page, plan.id, planIds(plan)]);
      else canvased.push([page, plan]);
      trail.push(`adopt ${page}: ${done(page)}`);
    },
    dropped: page => {
      dropped.push(page);
      trail.push(`dropped ${page}: ${done(page)}`);
      if (state.dropError) throw new Error(state.dropError);
    },
    restarted: page => { restarted.push(page); },
    openProcess: pid => {
      native.calls.push(`open ${pid}`);
      return native.process;
    },
    duplicate: (process, handle) => {
      native.calls.push(`dup ${process} ${handle}`);
      if (native.fail) throw new Error(native.fail);
      return native.copied;
    },
    closeHandle: handle => { native.calls.push(`close ${handle}`); },
    setTimer: (fn, ms) => {
      const timer: Timer = { fn, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    },
    listed: list => { lists.push(list.map(p => p.id)); },
    failed: () => { state.failed++; },
    toRuntime: m => void runtime.push(m),
    log: (text, level = 'info', source = '') => { logs.push(`${level} ${source}: ${text}`); },
    now: () => state.now,
  });
  pages.sync(specs);
  const say: Rig['say'] = (host, m) => pages.message(m, host);
  const open: Rig['open'] = (host, id, mode = 'frames') => {
    say(host, { t: 'pnOpen', component: DISPLAY, id, mode });
    const last = windows.findLast(w => w.spec.id === id && !w.destroyed);
    assert.ok(last, `no window for ${id}`);
    return last;
  };
  return { pages, windows, timers, logs, adopted, canvased, canvases, dropped, trail, restarted, lists, runtime, native, state, say, open };
}

// 一个面板页面(webContents 的 id)的计划；没有这一页、不是面板页面时为 null
function panelPlan(r: Rig, page: number): PanelPagePlan | null {
  const plan = r.pages.planOf(page);
  return plan?.kind === 'panel' ? plan : null;
}
// 一个面板页面这一刻的宽高
const sizeOf = (r: Rig, page: number): PageSize | undefined => panelPlan(r, page)?.size;

// 显示方所在的进程
const displayHost = (pid = 4321): FakeHost => new FakeHost(pid, [DISPLAY, 'a.other']);

test('指点事件的翻译：坐标从纹理像素换成页面像素，按住时带左键，滚轮方向反过来，移出不带坐标', () => {
  assert.deepEqual(toInputEvents({ kind: 'move', x: 300, y: 151, held: false }, 2), [{ type: 'mouseMove', x: 150, y: 76, modifiers: [] }]);
  assert.deepEqual(toInputEvents({ kind: 'move', x: 300, y: 150, held: true }, 1.5), [{ type: 'mouseMove', x: 200, y: 100, modifiers: ['leftbuttondown'] }]);
  assert.deepEqual(toInputEvents({ kind: 'down', x: 10, y: 20 }, 1), [{ type: 'mouseDown', x: 10, y: 20, button: 'left', clickCount: 1 }]);
  assert.deepEqual(toInputEvents({ kind: 'up', x: 10.4, y: 20.6 }, 1), [{ type: 'mouseUp', x: 10, y: 21, button: 'left', clickCount: 1 }]);
  assert.deepEqual(toInputEvents({ kind: 'wheel', x: 40, y: 60, dx: 0, dy: 120 }, 2), [{ type: 'mouseWheel', x: 20, y: 30, deltaX: -0, deltaY: -120 }]);
  assert.deepEqual(toInputEvents({ kind: 'wheel', x: 0, y: 0, dx: -30.4, dy: -7.6 }, 1), [{ type: 'mouseWheel', x: 0, y: 0, deltaX: 30, deltaY: 8 }]);
  assert.deepEqual(toInputEvents({ kind: 'leave' }, 2), [{ type: 'mouseLeave', x: 0, y: 0 }]);
});

test('指点事件的收窄：种类无法识别、坐标不是有限数、滚轮缺少滚动量的均不接受；舍弃多余字段', () => {
  assert.deepEqual(parseInput({ kind: 'move', x: 1, y: 2, held: true, extra: 1 }), { kind: 'move', x: 1, y: 2, held: true });
  assert.deepEqual(parseInput({ kind: 'move', x: 1, y: 2, held: 'yes' }), { kind: 'move', x: 1, y: 2, held: false });
  assert.deepEqual(parseInput({ kind: 'down', x: 0, y: 0 }), { kind: 'down', x: 0, y: 0 });
  assert.deepEqual(parseInput({ kind: 'up', x: 3, y: 4 }), { kind: 'up', x: 3, y: 4 });
  assert.deepEqual(parseInput({ kind: 'wheel', x: 3, y: 4, dx: 0, dy: -5 }), { kind: 'wheel', x: 3, y: 4, dx: 0, dy: -5 });
  assert.deepEqual(parseInput({ kind: 'leave', x: 'ignored' }), { kind: 'leave' });
  const bad: unknown[] = [
    null, 5, 'move', [], {}, { kind: 'click', x: 1, y: 2 }, { kind: 'move', x: '1', y: 2 }, { kind: 'move', x: 1 },
    { kind: 'down', x: Number.NaN, y: 2 }, { kind: 'up', x: 1, y: Number.POSITIVE_INFINITY }, { kind: 'wheel', x: 1, y: 2, dx: 1 }, { kind: 'wheel', x: 1, y: 2, dx: 1, dy: '2' },
  ];
  for (const raw of bad) assert.equal(parseInput(raw), null, JSON.stringify(raw));
});

test('一页加载的组件 id：根组件、各插槽的部件、服务，重复的只算一次', () => {
  const part = (id: string): PanelPlan['root'] => ({ id, name: id, config: {}, url: `fox://component/${id}/page.js` });
  const plan = planOf('a.kb', { parts: { sidepage: [part('a.one'), part('a.two')], layout: [{ id: 'a.d68', name: 'd68', config: {}, data: {}, renderer: 'keys' }], empty: [] }, services: [part('a.ime'), part('a.kb')] });
  assert.deepEqual(planIds(plan), ['a.kb', 'a.one', 'a.two', 'a.d68', 'a.ime']);
  assert.deepEqual(planIds(planOf('a.clock')), ['a.clock']);
});

test('打开页面：仅当前生效的显示方在其所在进程中可以打开；其他组件、其他进程、不在目录中的面板、无法识别的显示方式均返回 failed，不创建窗口', () => {
  const r = rig();
  const host = displayHost();
  const refused = (h: FakeHost, m: { component: string; id: string; mode: string }): unknown => {
    r.say(h, { t: 'pnOpen', ...m });
    const got = h.take();
    assert.equal(got.length, 1);
    const [first] = got;
    return first?.t === 'pnState' ? [first.id, first.state, first.detail] : first;
  };
  // 同一个进程里别的组件
  assert.deepEqual(refused(host, { component: 'a.other', id: 'a.clock', mode: 'frames' }), ['a.clock', 'failed', 'not the active display']);
  // 显示方不在发消息的这个进程里(冒用它的 id)
  assert.deepEqual(refused(new FakeHost(9, ['a.evil']), { component: DISPLAY, id: 'a.clock', mode: 'frames' }), ['a.clock', 'failed', 'not the active display']);
  assert.deepEqual(refused(host, { component: DISPLAY, id: 'a.none', mode: 'frames' }), ['a.none', 'failed', 'no such panel']);
  assert.deepEqual(refused(host, { component: DISPLAY, id: 'a.clock', mode: 'popup' }), ['a.clock', 'failed', 'bad request']);
  // 无显示方时任何组件均无法打开
  r.state.display = undefined;
  assert.deepEqual(refused(host, { component: DISPLAY, id: 'a.clock', mode: 'frames' }), ['a.clock', 'failed', 'not the active display']);
  // 舍弃面板 id 不是字符串的消息
  r.say(host, { t: 'pnOpen', component: DISPLAY, id: 7, mode: 'frames' });
  assert.deepEqual(host.take(), []);
  assert.equal(r.windows.length, 0);
  // 越权打开时记录警告，记在发起的组件名下；相同警告 10 秒内仅记录一次
  assert.deepEqual(r.logs, [
    'warn a.other: cannot open panel a.clock: only the active display component can open panel pages',
    `warn ${DISPLAY}: cannot open panel a.clock: only the active display component can open panel pages`,
  ]);
  // 更换显示方后：新显示方可以打开，原显示方不能
  r.state.display = 'a.other';
  assert.deepEqual(refused(host, { component: DISPLAY, id: 'a.clock', mode: 'frames' }), ['a.clock', 'failed', 'not the active display']);
  r.say(host, { t: 'pnOpen', component: 'a.other', id: 'a.clock', mode: 'frames' });
  assert.equal(r.windows.length, 1);
});

test('没有显示方来开时不建任何页面：目录里有面板、组件变了、发外观通知、组件进程退出都不建窗口', () => {
  const r = rig([specOf('a.kb', { keep: true }), specOf('a.clock')]);
  assert.deepEqual(r.pages.list.map(p => p.id), ['a.kb', 'a.clock']);
  r.pages.sync([specOf('a.kb', { keep: true }, { remotes: ['keyboard'] }), specOf('a.clock'), specOf('a.notes')]);
  r.pages.sendAll(PAGE_IPC.lookEvent, { dark: true, locale: 'en' });
  r.pages.hostGone(displayHost());
  assert.deepEqual([r.windows.length, r.adopted, r.timers.length, r.native.calls], [0, [], 0, []]);
  assert.equal(r.pages.planOf(100), null);
  r.pages.stop();
  assert.equal(r.windows.length, 0);
});

test('打开离屏页面：按清单的尺寸、倍数和是否发声创建窗口，登记后加载；创建后立即按页面尺寸设置一次大小、设置帧率，加载该面板自身的源；返回纹理大小和状态并开始绘制', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490, scale: 1.5, fps: 60, name: { en: 'Keyboard' } }, { sound: true, remotes: ['keyboard'] })]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  assert.deepEqual(win.spec, { id: 'a.kb', name: { en: 'Keyboard' }, mode: 'frames', width: 1400, height: 490, scale: 1.5, sound: true, focusable: true });
  assert.deepEqual(r.adopted, [[win.id, 'a.kb', ['a.kb']]]);
  assert.deepEqual(r.trail, [`adopt ${win.id}: `]);   // 登记时窗口尚未执行任何操作
  assert.deepEqual(win.take(), [
    'setContentSize 1400x490', 'setFrameRate 60', 'loadURL fox://a.kb.panel/panel.html',
    'throttle false', 'startPainting', 'invalidate',
  ]);
  assert.deepEqual(host.take(), [
    { t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 2100, height: 735 },
    { t: 'pnState', component: DISPLAY, id: 'a.kb', state: 'loading' },
  ]);
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, true]]);
  // 页面取计划：是这块面板的，宽高是这一页的，不是窗口方式，正被显示
  assert.deepEqual(r.pages.planOf(win.id), { ...planOf('a.kb', { sound: true, remotes: ['keyboard'] }), size: { width: 1400, height: 490 }, preview: false, visible: true });
  assert.equal(r.pages.planOf(999), null);
  assert.deepEqual([r.logs, r.timers.length, r.dropped], [[], 0, []]);
});

test('同一块面板只打开一页：同一进程再次打开时不创建新窗口，重新发送大小和状态并重绘一帧', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.events.loaded();
  win.take();
  host.take();
  const frame = frameOf(1n);
  win.events.paint(frame);
  host.take();
  assert.equal(r.open(host, 'a.clock'), win);
  assert.equal(r.windows.length, 1);
  assert.deepEqual(win.take(), ['throttle false', 'startPainting', 'invalidate']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.clock', width: 480, height: 200 }, { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'ready' }]);
  // 已释放此前交付的帧
  assert.equal(frame.released, 1);
  assert.equal(r.adopted.length, 1);
});

test('同一块面板只打开一页：显示方在其他进程中打开时接管原页面，前一进程收到 gone，其此后发送的消息无效', () => {
  const r = rig();
  const first = displayHost(1);
  const win = r.open(first, 'a.clock');
  win.events.loaded();
  const frame = frameOf(1n);
  win.events.paint(frame);
  first.take();
  win.take();
  const second = displayHost(2);
  assert.equal(r.open(second, 'a.clock'), win);
  assert.equal(r.windows.length, 1);
  assert.equal(frame.released, 1);
  assert.deepEqual(first.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'gone', detail: 'taken over' }]);
  assert.deepEqual(second.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.clock', width: 480, height: 200 }, { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'ready' }]);
  win.take();
  // 前一个进程的操作都不起作用
  r.say(first, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: false });
  r.say(first, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'down', x: 1, y: 1 } });
  r.say(first, { t: 'pnFps', component: DISPLAY, id: 'a.clock', fps: 5 });
  r.say(first, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: false });
  assert.deepEqual([win.take(), win.inputs, win.destroyed], [[], [], false]);
  // 新的一帧交给新的进程
  win.events.paint(frameOf(2n));
  assert.deepEqual(second.take().map(m => m.t), ['pnFrame']);
  assert.deepEqual(first.take(), []);
});

test('出帧：句柄复制到收帧进程后交付，每个进程的进程句柄仅打开一次；宽高为该帧纹理的像素', () => {
  const r = rig();
  const host = displayHost(4321);
  const win = r.open(host, 'a.clock');
  host.take();
  const a = frameOf(0xABCDn, 'frame', 482, 201);
  win.events.paint(a);
  win.events.paint(frameOf(0xABCEn));
  assert.deepEqual(r.native.calls, ['open 4321', `dup 700 ${0xABCDn}`, `dup 700 ${0xABCEn}`]);
  assert.deepEqual(host.take(), [
    { t: 'pnFrame', component: DISPLAY, id: 'a.clock', seq: 1, handle: '4242', width: 482, height: 201 },
    { t: 'pnFrame', component: DISPLAY, id: 'a.clock', seq: 2, handle: '4242', width: 480, height: 200 },
  ]);
  assert.equal(a.released, 0);
  // 使用完毕后归还：核心随即释放该帧；重复归还或归还不存在的帧不报错
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 99 });
  assert.equal(a.released, 1);
  // 进程重启(pid 变了)：关掉旧的进程句柄，重新打开
  host.pid = 5000;
  r.native.calls.length = 0;
  win.events.paint(frameOf(3n));
  assert.deepEqual(r.native.calls, ['close 700', 'open 5000', 'dup 700 3']);
  // 句柄值超过安全整数范围：照原值写成十进制
  host.take();
  const big = 0x1000_0000_0000_0001n;
  r.native.copied = big;
  win.events.paint(frameOf(big - 1n));
  assert.deepEqual(r.native.calls.at(-1), `dup 700 ${big - 1n}`);
  assert.deepEqual(host.take(), [{ t: 'pnFrame', component: DISPLAY, id: 'a.clock', seq: 4, handle: '1152921504606846977', width: 480, height: 200 }]);
});

test('出帧：无画面的事件、其他层的帧、无句柄的帧、无法复制的帧均释放且不交付；复制出错仅记录一条警告', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  host.take();
  win.events.paint(undefined);
  const popup = frameOf(1n, 'popup');
  const bare = frameOf(null);
  win.events.paint(popup);
  win.events.paint(bare);
  assert.deepEqual([popup.released, bare.released, r.native.calls], [1, 1, []]);
  // 复制失败
  r.native.copied = null;
  const lost = frameOf(2n);
  win.events.paint(lost);
  assert.equal(lost.released, 1);
  // 无法打开进程
  const other = rig();
  other.native.process = null;
  const w2 = other.open(displayHost(4321), 'a.clock');
  const shut = frameOf(3n);
  w2.events.paint(shut);
  w2.events.paint(frameOf(4n));
  assert.equal(shut.released, 1);
  assert.deepEqual(other.native.calls, ['open 4321', 'open 4321']);
  // 进程未运行
  host.pid = undefined;
  const idle = frameOf(5n);
  win.events.paint(idle);
  assert.equal(idle.released, 1);
  host.pid = 4321;
  // 复制抛出异常：释放该帧，相同警告 10 秒内仅记录一次
  r.native.fail = 'access denied';
  const thrown = [frameOf(6n), frameOf(7n)];
  for (const f of thrown) win.events.paint(f);
  assert.deepEqual(thrown.map(f => f.released), [1, 1]);
  assert.deepEqual(r.logs, ['warn a.clock: panel frame: access denied']);
  r.state.now += 10_000;
  win.events.paint(frameOf(8n));
  assert.equal(r.logs.length, 2);
  assert.deepEqual(host.take(), []);
  // 后续帧正常交付，帧号仅计已交付的帧
  r.native.fail = '';
  r.native.copied = 9000n;
  win.events.paint(frameOf(9n));
  assert.deepEqual(host.take(), [{ t: 'pnFrame', component: DISPLAY, id: 'a.clock', seq: 1, handle: '9000', width: 480, height: 200 }]);
});

test('两块面板各有页面：帧号分别计数，归还帧须指明正确的面板并由收帧进程归还；关闭一块面板时释放其未归还的帧，另一块不受影响', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes')]);
  const host = displayHost();
  const clock = r.open(host, 'a.clock');
  const notes = r.open(host, 'a.notes');
  assert.notEqual(clock, notes);
  host.take();
  const [c1, c2, n1] = [frameOf(10n), frameOf(11n), frameOf(20n)];
  clock.events.paint(c1);
  notes.events.paint(n1);
  clock.events.paint(c2);
  assert.deepEqual(host.take().map(m => (m.t === 'pnFrame' ? [m.id, m.seq] : m.t)), [['a.clock', 1], ['a.notes', 1], ['a.clock', 2]]);
  // 帧号对应其他面板或由其他进程归还：均不释放
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.notes', seq: 2 });
  r.say(displayHost(9), { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  assert.deepEqual([c1.released, c2.released, n1.released], [0, 0, 0]);
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  assert.deepEqual([c1.released, c2.released, n1.released], [1, 0, 0]);
  // 关闭一块：释放未归还的帧，注销先于销毁窗口；另一块正常出帧和归还
  r.trail.length = 0;
  clock.take();
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: false });
  assert.deepEqual([c1.released, c2.released, n1.released, clock.destroyed, notes.destroyed], [1, 1, 0, true, false]);
  assert.deepEqual(r.trail, [`dropped ${clock.id}: `]);
  assert.deepEqual(clock.take(), ['destroy']);
  // 关闭后的归还帧和重复关闭均忽略
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 2 });
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: false });
  assert.deepEqual([c2.released, r.dropped], [1, [clock.id]]);
  notes.events.paint(frameOf(21n));
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.notes', seq: 1 });
  assert.deepEqual([n1.released, host.take().map(m => m.t)], [1, ['pnFrame']]);
  // 关过的面板再开是新的页面
  const again = r.open(host, 'a.clock');
  assert.notEqual(again, clock);
  assert.equal(r.windows.length, 3);
});

test('注销出错：窗口仍被销毁，移除页面并记录一条警告', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  r.state.dropError = 'gone';
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: false });
  assert.equal(win.destroyed, true);
  assert.deepEqual(r.logs, ['warn a.clock: panel page closed: gone']);
  assert.equal(r.pages.planOf(win.id), null);
  r.state.dropError = '';
  assert.notEqual(r.open(host, 'a.clock'), win);
});

test('保留帧上限：每页最多为收帧方保留 HELD_MAX 帧，超出时释放最早的一帧并发送 pnDrop', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  host.take();
  const frames = Array.from({ length: HELD_MAX + 2 }, (_, i) => frameOf(BigInt(i + 1)));
  for (const f of frames.slice(0, HELD_MAX)) win.events.paint(f);
  assert.deepEqual(frames.map(f => f.released), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(host.take().map(m => m.t), ['pnFrame', 'pnFrame', 'pnFrame', 'pnFrame']);
  win.events.paint(frames[HELD_MAX]);
  assert.deepEqual(frames.map(f => f.released), [1, 0, 0, 0, 0, 0]);
  assert.deepEqual(host.take(), [
    { t: 'pnDrop', component: DISPLAY, id: 'a.clock', seq: 1 },
    { t: 'pnFrame', component: DISPLAY, id: 'a.clock', seq: 5, handle: '4242', width: 480, height: 200 },
  ]);
  // 收帧方归还一帧后释放名额，下一帧不淘汰
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 3 });
  win.events.paint(frames[HELD_MAX + 1]);
  assert.deepEqual(frames.map(f => f.released), [1, 0, 1, 0, 0, 0]);
  assert.deepEqual(host.take().map(m => m.t), ['pnFrame']);
  // 重复归还已淘汰的帧不报错
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  assert.equal(frames[0]?.released, 1);
});

test('停止绘制和恢复：停止绘制后页面不出帧并启用后台节流，恢复时重绘一帧；页面收到显示状态的通知；重复的请求不重复执行', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.take();
  win.sent.length = 0;
  host.take();
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: false });
  assert.deepEqual(win.take(), ['stopPainting', 'throttle true']);
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, false]]);
  // 停止绘制期间到达的帧予以释放，不交付
  const late = frameOf(1n);
  win.events.paint(late);
  assert.equal(late.released, 1);
  assert.deepEqual([host.take(), r.native.calls], [[], []]);
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: false });
  assert.deepEqual(win.take(), []);
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: true });
  assert.deepEqual(win.take(), ['throttle false', 'startPainting', 'invalidate']);
  assert.deepEqual(win.sent.slice(1), [[PAGE_IPC.visibleEvent, true]]);
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: true });
  assert.deepEqual(win.take(), []);
  win.events.paint(frameOf(2n));
  assert.deepEqual(host.take().map(m => m.t), ['pnFrame']);
  // 页面加载时取得的计划带当时的显示状态；加载完成时不另发通知，显示状态变化不引起重载
  assert.equal(panelPlan(r, win.id)?.visible, true);
  win.sent.length = 0;
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: false });
  win.take();
  assert.equal(panelPlan(r, win.id)?.visible, false);
  win.events.loaded();
  r.pages.sync([specOf('a.clock')]);
  assert.deepEqual([win.sent, win.take()], [[[PAGE_IPC.visibleEvent, false]], []]);
});

test('帧率：不超过清单中的上限、不低于 1；非数值的忽略', () => {
  const r = rig([specOf('a.clock', { fps: 30 })]);
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.take();
  for (const fps of [15, 90, 0, 12.6, Number.NaN, '10']) r.say(host, { t: 'pnFps', component: DISPLAY, id: 'a.clock', fps });
  assert.deepEqual(win.take(), ['setFrameRate 15', 'setFrameRate 30', 'setFrameRate 1', 'setFrameRate 13']);
});

test('指点事件：收帧方发送的事件转换为页面像素后交给页面；格式错误的舍弃', () => {
  const r = rig([specOf('a.clock', { scale: 2 })]);
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'move', x: 200, y: 100, held: false } });
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'down', x: 200, y: 100 } });
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'bad' } });
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'up', x: 200, y: 100 } });
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'leave' } });
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.none', event: { kind: 'leave' } });
  assert.deepEqual(win.inputs, [
    { type: 'mouseMove', x: 100, y: 50, modifiers: [] },
    { type: 'mouseDown', x: 100, y: 50, button: 'left', clickCount: 1 },
    { type: 'mouseUp', x: 100, y: 50, button: 'left', clickCount: 1 },
    { type: 'mouseLeave', x: 0, y: 0 },
  ]);
});

test('保留期：收帧进程退出后页面停止绘制并保留 LINGER_MS，关闭其进程句柄；保留期内显示方再次打开时复用原页面', () => {
  const r = rig();
  const host = displayHost(4321);
  const win = r.open(host, 'a.clock');
  win.events.loaded();
  const held = frameOf(1n);
  win.events.paint(held);
  win.take();
  host.take();
  r.native.calls.length = 0;
  r.pages.hostGone(host);
  assert.deepEqual(win.take(), ['stopPainting', 'throttle true']);
  assert.deepEqual([held.released, win.destroyed, r.native.calls], [1, false, ['close 700']]);
  assert.deepEqual(r.timers.map(t => [t.ms, t.cancelled]), [[LINGER_MS, false]]);
  assert.equal(LINGER_MS, 120_000);
  // 保留期内页面继续存在：不交付帧，状态照常记录
  win.events.paint(frameOf(2n));
  assert.deepEqual(host.take(), []);
  // 进程重启后显示方再次打开：仍为原窗口，取消计时，重新出帧。页面未重新加载、未重新登记：页面内容(输入框中未发送的文字)均保留
  const again = displayHost(5555);
  assert.equal(r.open(again, 'a.clock'), win);
  assert.equal(r.windows.length, 1);
  assert.deepEqual(r.timers.map(t => t.cancelled), [true]);
  assert.deepEqual(win.take(), ['throttle false', 'startPainting', 'invalidate']);
  assert.deepEqual([r.adopted.length, r.dropped, r.restarted, win.destroyed], [1, [], [], false]);
  assert.deepEqual(r.pages.planOf(win.id), { ...planOf('a.clock'), size: { width: 480, height: 200 }, preview: false, visible: true });
  assert.deepEqual(again.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.clock', width: 480, height: 200 }, { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'ready' }]);
  win.events.paint(frameOf(3n));
  assert.deepEqual(again.take().map(m => m.t), ['pnFrame']);
  // 已取消的计时到期时不销毁页面
  r.timers[0]?.fn();
  assert.equal(win.destroyed, false);
});

test('保留期：到期仍未被接管的页面销毁并注销；显示方停用时释放的页面(pnClose 带 linger)同样保留，直接关闭的立即销毁', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes'), specOf('a.todo')]);
  const host = displayHost();
  const clock = r.open(host, 'a.clock');
  const notes = r.open(host, 'a.notes');
  const todo = r.open(host, 'a.todo');
  for (const w of [clock, notes, todo]) w.take();
  // 放开一页：保留
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: true });
  assert.deepEqual([clock.take(), clock.destroyed, r.timers.length], [['stopPainting', 'throttle true'], false, 1]);
  // 直接关闭一页：立即销毁，不启动计时
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.notes', linger: false });
  assert.deepEqual([notes.take(), notes.destroyed, r.timers.length, r.dropped], [['destroy'], true, 1, [notes.id]]);
  // 进程退出：仍由该进程收帧的页面同样进入保留期；已释放的页面不重新计时
  r.pages.hostGone(host);
  assert.deepEqual(r.timers.map(t => [t.ms, t.cancelled]), [[LINGER_MS, false], [LINGER_MS, false]]);
  // 到期：各自销毁
  r.timers[0]?.fn();
  assert.deepEqual([clock.destroyed, todo.destroyed, r.dropped], [true, false, [notes.id, clock.id]]);
  r.timers[1]?.fn();
  assert.deepEqual([todo.destroyed, r.dropped], [true, [notes.id, clock.id, todo.id]]);
  assert.equal(r.pages.planOf(clock.id), null);
  // 销毁之后再开是新的窗口
  const fresh = r.open(displayHost(), 'a.clock');
  assert.notEqual(fresh, clock);
  assert.equal(r.windows.length, 4);
});

test('换显示方式：离屏的页面改用窗口方式开时销毁重建；窗口方式建好也按页面尺寸设一次大小，不设帧率，大小按页面像素报，停画是隐藏窗口', () => {
  const r = rig([specOf('a.clock', { scale: 2 })]);
  const host = displayHost();
  const offscreen = r.open(host, 'a.clock');
  const held = frameOf(1n);
  offscreen.events.paint(held);
  host.take();
  const win = r.open(host, 'a.clock', 'window');
  assert.notEqual(win, offscreen);
  assert.deepEqual([offscreen.destroyed, held.released, r.dropped], [true, 1, [offscreen.id]]);
  assert.deepEqual(win.spec, { id: 'a.clock', name: 'a.clock', mode: 'window', width: 480, height: 200, scale: 1, sound: false, focusable: true });
  assert.deepEqual(win.take(), ['setContentSize 480x200', 'loadURL fox://a.clock.panel/panel.html', 'show']);
  // 同一进程更换显示方式：不发送 gone
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.clock', width: 480, height: 200 }, { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'loading' }]);
  assert.equal(panelPlan(r, win.id)?.preview, true);
  // 停画 / 恢复 = 隐藏 / 显示窗口；页面同样得到通知
  win.sent.length = 0;
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: false });
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: true });
  assert.deepEqual(win.take(), ['hide', 'show']);
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, false], [PAGE_IPC.visibleEvent, true]]);
  // 窗口方式下忽略帧率设置和窗口大小变化；指点事件按页面像素计算
  r.say(host, { t: 'pnFps', component: DISPLAY, id: 'a.clock', fps: 10 });
  win.size = [300, 100];
  win.events.resized();
  assert.deepEqual(win.take(), []);
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'down', x: 30, y: 40 } });
  assert.deepEqual(win.inputs, [{ type: 'mouseDown', x: 30, y: 40, button: 'left', clickCount: 1 }]);
  // 忽略旧窗口迟到的事件；迟到的帧予以释放，不复制、不交付
  r.native.calls.length = 0;
  const late = frameOf(2n);
  offscreen.events.loaded();
  offscreen.events.closed();
  offscreen.events.paint(late);
  offscreen.events.paint(undefined);
  assert.deepEqual([host.take(), late.released, r.native.calls, win.destroyed], [[], 1, [], false]);
  // 换回离屏：再重建一次
  const back = r.open(host, 'a.clock', 'frames');
  assert.deepEqual([win.destroyed, back.spec.mode, r.windows.length], [true, 'frames', 3]);
});

test('页面关闭后其窗口迟到的帧予以释放：不复制句柄，不交付', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.events.loaded();
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: false });
  host.take();
  r.native.calls.length = 0;
  const late = frameOf(9n);
  win.events.paint(late);
  assert.deepEqual([late.released, r.native.calls, host.take()], [1, [], []]);
});

test('更换显示方式：其他进程以另一种方式打开时，前一收帧方收到 gone，释放其持有的帧，页面销毁并重建', () => {
  const r = rig();
  const first = displayHost(1);
  const offscreen = r.open(first, 'a.clock');
  offscreen.events.loaded();
  const held = frameOf(1n);
  offscreen.events.paint(held);
  first.take();
  const second = displayHost(2);
  const win = r.open(second, 'a.clock', 'window');
  assert.notEqual(win, offscreen);
  assert.deepEqual([offscreen.destroyed, held.released, win.spec.mode, r.windows.length], [true, 1, 'window', 2]);
  assert.deepEqual(first.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'gone', detail: 'taken over' }]);
  assert.deepEqual(second.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.clock', width: 480, height: 200 }, { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'loading' }]);
});

test('出过错的页面：别的进程来开时销毁重建，前一个收帧方得到 gone', () => {
  const r = rig();
  const first = displayHost(1);
  const broken = r.open(first, 'a.clock');
  broken.events.failed('page process gone: crashed 1');
  first.take();
  const second = displayHost(2);
  const win = r.open(second, 'a.clock');
  assert.notEqual(win, broken);
  assert.deepEqual([broken.destroyed, r.windows.length], [true, 2]);
  assert.deepEqual(first.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'gone', detail: 'taken over' }]);
  assert.deepEqual(second.take().map(m => m.t), ['pnSize', 'pnState']);
});

test('同一进程中的其他组件：其 pnOpen 被拒后发送的 pnClose、pnPaint、pnRelease、pnInput、pnFps 均无效，生效显示方的页面不受影响', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.events.loaded();
  const held = frameOf(1n);
  win.events.paint(held);
  host.take();
  win.take();
  r.say(host, { t: 'pnOpen', component: 'a.other', id: 'a.clock', mode: 'frames' });
  assert.deepEqual(host.take(), [{ t: 'pnState', component: 'a.other', id: 'a.clock', state: 'failed', detail: 'not the active display' }]);
  r.say(host, { t: 'pnRelease', component: 'a.other', id: 'a.clock', seq: 1 });
  r.say(host, { t: 'pnPaint', component: 'a.other', id: 'a.clock', on: false });
  r.say(host, { t: 'pnInput', component: 'a.other', id: 'a.clock', event: { kind: 'down', x: 1, y: 1 } });
  r.say(host, { t: 'pnFps', component: 'a.other', id: 'a.clock', fps: 5 });
  r.say(host, { t: 'pnClose', component: 'a.other', id: 'a.clock', linger: true });
  r.say(host, { t: 'pnClose', component: 'a.other', id: 'a.clock', linger: false });
  // 生效的显示方自己的，帧的序号不是数时同样无效
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: '1' });
  assert.deepEqual([win.take(), win.inputs, win.destroyed, held.released, r.timers.length, r.dropped, host.take()], [[], [], false, 0, 0, [], []]);
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  assert.equal(held.released, 1);
});

test('同一进程中更换显示方：新显示方打开时接管原页面，前一组件收到 gone，其此后发送的消息无效', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.events.loaded();
  host.take();
  win.take();
  r.state.display = 'a.other';
  r.say(host, { t: 'pnOpen', component: 'a.other', id: 'a.clock', mode: 'frames' });
  assert.equal(r.windows.length, 1);
  assert.deepEqual(host.take(), [
    { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'gone', detail: 'taken over' },
    { t: 'pnSize', component: 'a.other', id: 'a.clock', width: 480, height: 200 },
    { t: 'pnState', component: 'a.other', id: 'a.clock', state: 'ready' },
  ]);
  win.take();
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: false });
  assert.equal(win.destroyed, false);
  win.events.paint(frameOf(3n));
  assert.deepEqual(host.take(), [{ t: 'pnFrame', component: 'a.other', id: 'a.clock', seq: 1, handle: '4242', width: 480, height: 200 }]);
  r.say(host, { t: 'pnClose', component: 'a.other', id: 'a.clock', linger: false });
  assert.equal(win.destroyed, true);
});

test('其他组件进程退出：非该进程收帧的页面不受影响——继续绘制，不启动保留期计时，帧正常交付；关闭其进程句柄', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes')]);
  const host = displayHost(4321);
  const clock = r.open(host, 'a.clock');
  clock.events.loaded();
  // 另一进程曾接收一帧(保留了进程句柄)，随后显示方切回 host 所在进程
  const other = displayHost(9000);
  const notes = r.open(other, 'a.notes');
  notes.events.paint(frameOf(5n));
  r.open(host, 'a.notes');
  clock.events.paint(frameOf(1n));
  for (const w of [clock, notes]) w.take();
  host.take();
  r.native.calls.length = 0;
  r.pages.hostGone(other);
  r.pages.hostGone(new FakeHost(7, ['a.ime']));
  assert.deepEqual([clock.take(), notes.take(), r.timers.length, r.native.calls], [[], [], 0, ['close 700']]);
  clock.events.paint(frameOf(2n));
  notes.events.paint(frameOf(3n));
  assert.deepEqual(host.take().map(m => (m.t === 'pnFrame' ? `${m.id} ${m.seq}` : m.t)), ['a.clock 2', 'a.notes 2']);
});

test('页面总数上限：同时最多 PANEL_PAGES_MAX 页，超出时打开返回 failed；关闭一页后可再次打开；再次打开已打开的面板不计为新页面', () => {
  assert.equal(PANEL_PAGES_MAX, 12);
  const ids = Array.from({ length: PANEL_PAGES_MAX + 1 }, (_, i) => `a.p${i}`);
  const r = rig(ids.map(id => specOf(id)));
  const host = displayHost();
  for (const id of ids.slice(0, PANEL_PAGES_MAX)) r.open(host, id);
  assert.equal(r.windows.length, PANEL_PAGES_MAX);
  host.take();
  const extra = ids[PANEL_PAGES_MAX] ?? '';
  r.say(host, { t: 'pnOpen', component: DISPLAY, id: extra, mode: 'frames' });
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: extra, state: 'failed', detail: 'too many panels' }]);
  assert.equal(r.windows.length, PANEL_PAGES_MAX);
  assert.deepEqual(r.logs, [`warn ${DISPLAY}: cannot open panel ${extra}: 12 panel pages are open already`]);
  // 再次打开已打开的面板正常处理
  r.open(host, 'a.p0');
  assert.equal(r.windows.length, PANEL_PAGES_MAX);
  // 保留期内的页面同样占用名额；关闭一页后释放名额
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.p1', linger: true });
  r.say(host, { t: 'pnOpen', component: DISPLAY, id: extra, mode: 'frames' });
  assert.equal(r.windows.length, PANEL_PAGES_MAX);
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.p2', linger: false });
  r.open(host, extra);
  assert.equal(r.windows.length, PANEL_PAGES_MAX + 1);
});

test('组件变化：仅重载计划变化的页面并更新为新计划的登记，其他页面不变；计划未变时不执行任何操作', () => {
  const a = specOf('a.clock');
  const b = specOf('a.notes');
  const r = rig([a, b]);
  const host = displayHost();
  const clock = r.open(host, 'a.clock');
  const notes = r.open(host, 'a.notes');
  for (const w of [clock, notes]) {
    w.events.loaded();
    w.take();
  }
  host.take();
  r.adopted.length = 0;
  // 内容相同的新对象：不视为变化
  r.pages.sync([specOf('a.clock'), specOf('a.notes')]);
  assert.deepEqual([clock.take(), notes.take(), host.take(), r.adopted], [[], [], [], []]);
  // 一块面板的入口文件变了(地址里的修改时间)、多了一个服务
  const service = { id: 'a.ime', name: 'ime', config: {}, url: 'fox://component/a.ime/page.js?t=1' };
  const next = specOf('a.notes', {}, { root: { ...b.plan.root, url: 'fox://component/a.notes/panel.js?t=2' }, services: [service], remotes: ['keyboard'] });
  r.pages.sync([a, next]);
  assert.deepEqual([clock.take(), notes.take()], [[], ['reload']]);
  assert.deepEqual(r.adopted, [[notes.id, 'a.notes', ['a.notes', 'a.ime']]]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.notes', state: 'loading' }]);
  assert.deepEqual(r.pages.planOf(notes.id), { ...next.plan, size: { width: 480, height: 200 }, preview: false, visible: true });
  // 重载完成后恢复为 ready
  notes.events.restarted();
  notes.events.loaded();
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.notes', state: 'ready' }]);
  assert.deepEqual(r.restarted, [notes.id]);
  // 只有设置变了的部件所在的那一页重载
  const part = { id: 'a.side', name: 'side', config: { n: 1 }, url: 'fox://component/a.side/page.js?t=1' };
  r.pages.sync([specOf('a.clock', {}, { parts: { sidepage: [part] } }), next]);
  assert.deepEqual([clock.take(), notes.take()], [['reload'], []]);
  r.pages.sync([specOf('a.clock', {}, { parts: { sidepage: [{ ...part, config: { n: 2 } }] } }), next]);
  assert.deepEqual([clock.take(), notes.take()], [['reload'], []]);
  assert.equal(r.windows.length, 2);
});

test('组件变化：面板已不在目录中的页面销毁，收帧方收到 gone；此后该面板无法打开', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes')]);
  const host = displayHost();
  const clock = r.open(host, 'a.clock');
  const notes = r.open(host, 'a.notes');
  const held = frameOf(1n);
  clock.events.paint(held);
  host.take();
  r.pages.sync([specOf('a.notes')]);
  assert.deepEqual([clock.destroyed, notes.destroyed, held.released, r.dropped], [true, false, 1, [clock.id]]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'gone', detail: 'removed' }]);
  r.say(host, { t: 'pnOpen', component: DISPLAY, id: 'a.clock', mode: 'frames' });
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'failed', detail: 'no such panel' }]);
  // 保留期内的页面被移除时无需通知，计时到期也不报错
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.notes', linger: true });
  r.pages.sync([]);
  assert.deepEqual([notes.destroyed, host.take(), r.timers.map(t => t.cancelled)], [true, [], [true]]);
  r.timers[0]?.fn();
});

test('组件变化：页面尺寸变化时调整窗口大小并通知收帧方；帧率上限变化时同步设置；纹理倍数或发声设置变化时重建窗口，收帧方和绘制状态保持不变', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490, scale: 2, fps: 60 })]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  win.take();
  host.take();
  // 尺寸：需加载的内容没有变化时页面同样重载
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 2, fps: 60 })]);
  assert.deepEqual(win.take(), ['setContentSize 1000x350', 'reload']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 2000, height: 700 }]);
  // 帧率上限
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 2, fps: 30 })]);
  assert.deepEqual([win.take(), host.take()], [['setFrameRate 30'], []]);
  // 倍数：重建，新窗口采用新倍数；由同一收帧方继续接收
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.kb', on: false });
  win.take();
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 1, fps: 30 })]);
  const rebuilt = r.windows.at(-1);
  assert.ok(rebuilt && rebuilt !== win);
  assert.deepEqual([win.destroyed, rebuilt.spec.scale, r.windows.length], [true, 1, 2]);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 1000, height: 350 }, { t: 'pnState', component: DISPLAY, id: 'a.kb', state: 'loading' }]);
  // 重建前已停止绘制：新窗口不开始绘制，页面取得的计划写明未显示
  assert.deepEqual(rebuilt.take(), ['setContentSize 1000x350', 'setFrameRate 30', 'loadURL fox://a.kb.panel/panel.html', 'stopPainting', 'throttle true']);
  assert.equal(panelPlan(r, rebuilt.id)?.visible, false);
  const late = frameOf(1n);
  rebuilt.events.paint(late);
  assert.equal(late.released, 1);
  // 是否发声
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 1, fps: 30 }, { sound: true })]);
  assert.deepEqual([rebuilt.destroyed, r.windows.length, r.windows.at(-1)?.spec.sound], [true, 3, true]);
});

test('组件变了：能不能取得焦点变了，窗口方式的页面重建窗口、新窗口按新的建，离屏方式的页面只重载', () => {
  const r = rig([specOf('a.kb'), specOf('a.clock')]);
  const host = displayHost();
  const win = r.open(host, 'a.kb', 'window');
  const offscreen = r.open(host, 'a.clock');
  assert.deepEqual([win.spec.focusable, offscreen.spec.focusable], [true, true]);
  win.take();
  offscreen.take();
  r.pages.sync([specOf('a.kb', {}, { focusable: false }), specOf('a.clock', {}, { focusable: false })]);
  const rebuilt = r.windows.at(-1);
  assert.ok(rebuilt && rebuilt !== win && rebuilt !== offscreen);
  assert.deepEqual([win.destroyed, rebuilt.spec.id, rebuilt.spec.mode, rebuilt.spec.focusable], [true, 'a.kb', 'window', false]);
  assert.deepEqual([offscreen.destroyed, offscreen.take(), r.windows.length], [false, ['reload'], 3]);
  // 恢复原设置：窗口方式的页面再次重建
  r.pages.sync([specOf('a.kb'), specOf('a.clock', {}, { focusable: false })]);
  assert.deepEqual([rebuilt.destroyed, r.windows.at(-1)?.spec.focusable, r.windows.length, offscreen.take()], [true, true, 4, []]);
});

test('组件变化：重建隐藏的窗口时新窗口不显示；正在显示的窗口重建后仍显示', () => {
  const r = rig([specOf('a.kb'), specOf('a.clock')]);
  const host = displayHost();
  r.open(host, 'a.kb', 'window');
  r.open(host, 'a.clock', 'window');
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.kb', on: false });
  r.pages.sync([specOf('a.kb', {}, { focusable: false }), specOf('a.clock', {}, { focusable: false })]);
  const [hidden, shown] = r.windows.slice(-2);
  assert.ok(hidden && shown);
  assert.deepEqual([hidden.spec.id, hidden.take()], ['a.kb', ['setContentSize 480x200', 'loadURL fox://a.kb.panel/panel.html', 'hide']]);
  assert.deepEqual([shown.spec.id, shown.take()], ['a.clock', ['setContentSize 480x200', 'loadURL fox://a.clock.panel/panel.html', 'show']]);
  // 显示方恢复显示时窗口显示
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.kb', on: true });
  assert.deepEqual(hidden.take(), ['show']);
});

test('组件变化：保留期内需要重建的页面仅销毁、不创建新窗口(无收帧方的离屏窗口不进行无效绘制)；显示方再次打开时按新清单创建', () => {
  const r = rig([specOf('a.kb', { scale: 2 })]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  r.pages.hostGone(host);
  win.take();
  host.take();
  r.pages.sync([specOf('a.kb', { scale: 1.5 })]);
  assert.deepEqual([win.take(), win.destroyed, r.windows.length, r.dropped, r.timers.map(t => t.cancelled)], [['destroy'], true, 1, [win.id], [true]]);
  assert.deepEqual(host.take(), []);
  assert.equal(r.pages.planOf(win.id), null);
  // 已取消的计时到期不报错；原收帧方的消息无效
  r.timers[0]?.fn();
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.kb', on: true });
  assert.equal(r.windows.length, 1);
  const fresh = r.open(displayHost(5), 'a.kb');
  assert.deepEqual([fresh.spec.scale, r.windows.length], [1.5, 2]);
});

test('面板目录：仅在变化时发出通知；页面计划变化而目录未变时不通知', () => {
  const r = rig([]);
  assert.deepEqual([r.lists, r.pages.list], [[], []]);
  r.pages.sync([specOf('a.clock'), specOf('a.notes')]);
  r.pages.sync([specOf('a.clock'), specOf('a.notes', {}, { remotes: ['keyboard'] })]);
  assert.deepEqual(r.lists, [['a.clock', 'a.notes']]);
  assert.deepEqual(r.pages.list.map(p => p.id), ['a.clock', 'a.notes']);
  r.pages.sync([specOf('a.notes'), specOf('a.clock')]);
  r.pages.sync([specOf('a.notes', { meters: 0.8 }), specOf('a.clock')]);
  r.pages.sync([]);
  assert.deepEqual(r.lists.slice(1), [['a.notes', 'a.clock'], ['a.notes', 'a.clock'], []]);
});

test('加载失败和渲染进程退出：收帧方收到 failed 和原因，记入该面板的错误并写入日志；加载成功后清除；显示方再次打开时重建窗口', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes')]);
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  host.take();
  win.events.failed('ERR_FILE_NOT_FOUND (-6)');
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'failed', detail: 'ERR_FILE_NOT_FOUND (-6)' }]);
  assert.deepEqual([...r.pages.errors], [['a.clock', 'ERR_FILE_NOT_FOUND (-6)']]);
  assert.deepEqual([r.state.failed, r.logs], [1, ['error a.clock: panel page failed: ERR_FILE_NOT_FOUND (-6)']]);
  // 相同错误再次上报时不重复通知
  win.events.failed('ERR_FILE_NOT_FOUND (-6)');
  assert.deepEqual([host.take(), r.state.failed], [[], 1]);
  // 显示方再次打开：销毁并重建，从加载阶段开始；清除错误
  const again = r.open(host, 'a.clock');
  assert.notEqual(again, win);
  assert.deepEqual([win.destroyed, [...r.pages.errors], r.state.failed], [true, [], 2]);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.clock', width: 480, height: 200 }, { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'loading' }]);
  again.events.loaded();
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'ready' }]);
  // 渲染进程退出
  again.events.failed('page process gone: crashed 1');
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'failed', detail: 'page process gone: crashed 1' }]);
  assert.deepEqual([...r.pages.errors], [['a.clock', 'page process gone: crashed 1']]);
  // 组件变化导致该页重载：重新加载完成后清除错误
  r.pages.sync([specOf('a.clock', {}, { remotes: ['x'] }), specOf('a.notes')]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'loading' }]);
  again.events.loaded();
  assert.deepEqual([host.take(), [...r.pages.errors]], [[{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'ready' }], []]);
  // 出错页面销毁时一并清除错误
  const notes = r.open(host, 'a.notes');
  notes.events.failed('boom');
  assert.equal(r.pages.errors.get('a.notes'), 'boom');
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.notes', linger: false });
  assert.deepEqual([...r.pages.errors], []);
});

test('页面自行重新加载：通知宿主(清除其登记的总线频道)，状态回到 loading，加载完成后恢复为 ready', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.events.restarted();
  win.events.loaded();
  host.take();
  assert.deepEqual(r.restarted, [win.id]);
  win.events.restarted();
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'loading' }]);
  win.events.loaded();
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'ready' }]);
  assert.deepEqual(r.restarted, [win.id, win.id]);
});

test('离屏窗口被系统调整大小：恢复为登记的尺寸，同一页仅记录一次警告；相差数个像素时不处理', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490 })]);
  const win = r.open(displayHost(), 'a.kb');
  win.take();
  win.size = [1403, 487];
  win.events.resized();
  assert.deepEqual([win.take(), r.logs], [[], []]);
  win.size = [1750, 613];
  win.events.resized();
  assert.deepEqual(win.take(), ['setContentSize 1400x490']);
  assert.deepEqual(r.logs, ['warn a.kb: panel page was resized to 1750×613 by the system, restored to 1400×490']);
  win.size = [700, 245];
  win.events.resized();
  assert.deepEqual([win.take(), r.logs.length], [['setContentSize 1400x490'], 1]);
});

test('离屏页面绘制尺寸比登记尺寸多出数个像素：将窗口按差值缩小；同一尺寸的帧仅比对一次，每页最多调整两次；差值较大时不调整', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490 }), specOf('a.big', { width: 1400, height: 490, scale: 2 }), specOf('a.clock')]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  win.take();
  // 正好是登记的尺寸：不动
  win.events.paint(frameOf(1n, 'frame', 1400, 490));
  assert.deepEqual(win.take(), []);
  // 宽高各多 1 像素：窗口各缩小 1；尚未到达的同尺寸帧不计入
  win.events.paint(frameOf(2n, 'frame', 1401, 491));
  win.events.paint(frameOf(3n, 'frame', 1401, 491));
  win.events.resized();
  assert.deepEqual([win.take(), r.logs], [['setContentSize 1399x489'], []]);
  // 缩小后绘制尺寸一致：窗口不再调整；帧正常交给收帧方，宽高为帧的像素
  host.take();
  win.events.paint(frameOf(4n, 'frame', 1400, 490));
  assert.deepEqual(win.take(), []);
  assert.deepEqual(host.take().map(m => (m.t === 'pnFrame' ? [m.width, m.height] : m.t)), [[1400, 490]]);
  // 被系统改了大小时改回的是设小之后的大小
  win.size = [1750, 613];
  win.events.resized();
  assert.deepEqual(win.take(), ['setContentSize 1399x489']);
  // 别的层的帧不比对
  win.events.paint(frameOf(5n, 'popup', 300, 100));
  assert.deepEqual(win.take(), []);

  // 纹理为 2 倍：按页面像素计算；缩小后若少 1 像素则恢复原尺寸，每页仅调整两次
  const big = r.open(host, 'a.big');
  big.take();
  big.events.paint(frameOf(6n, 'frame', 2802, 980));
  assert.deepEqual(big.take(), ['setContentSize 1399x490']);
  big.events.paint(frameOf(7n, 'frame', 2798, 980));
  assert.deepEqual(big.take(), ['setContentSize 1400x490']);
  big.events.paint(frameOf(8n, 'frame', 2802, 982));
  big.events.paint(frameOf(9n, 'frame', 2800, 980));
  assert.deepEqual(big.take(), []);

  // 差值较大(窗口被系统限制缩小)：不在此处理
  const clock = r.open(host, 'a.clock');
  clock.take();
  clock.events.paint(frameOf(10n, 'frame', 300, 200));
  clock.events.paint(frameOf(11n, 'frame', 480, 205));
  assert.deepEqual(clock.take(), []);
  // 窗口方式下不比对
  const shown = r.open(host, 'a.clock', 'window');
  shown.take();
  shown.events.paint(frameOf(12n, 'frame', 481, 201));
  assert.deepEqual(shown.take(), []);
});

test('离屏页面的尺寸在清单中修改：按新尺寸设置窗口，不保留此前为匹配画面而缩小的差值，重新比对', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490 })]);
  const win = r.open(displayHost(), 'a.kb');
  win.take();
  win.events.paint(frameOf(1n, 'frame', 1401, 491));
  assert.deepEqual(win.take(), ['setContentSize 1399x489']);
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350 })]);
  assert.deepEqual(win.take(), ['setContentSize 1000x350', 'reload']);
  win.events.paint(frameOf(2n, 'frame', 1001, 350));
  assert.deepEqual(win.take(), ['setContentSize 999x350']);
});

test('页面请求的宽高：null 表示清单中的值，数值取整并限制在 64–4096；非数值、缺少一项、纹理像素超过上限的不修改', () => {
  const info = infoOf('a.kb', { width: 1400, height: 490, scale: 1.5 });
  assert.deepEqual(pageSize(info, null, null), { width: 1400, height: 490 });
  assert.deepEqual(pageSize(info, 932.6, null), { width: 933, height: 490 });
  assert.deepEqual(pageSize(info, 10, 9000), { width: 64, height: 4096 });
  assert.deepEqual([pageSize(info, '900', null), pageSize(info, NaN, 490), pageSize(info, Infinity, 490), pageSize(info, 900, undefined)], [null, null, null, null]);
  // 1.5 倍下 1900×1000 是 4 275 000 个纹理像素，超过上限；1 倍下放得下
  assert.equal(pageSize(info, 1900, 1000), null);
  assert.deepEqual(pageSize({ ...info, scale: 1 }, 1900, 1000), { width: 1900, height: 1000 });
});

test('页面修改自身宽高：窗口调整大小，收帧方收到新的纹理像素，计划中的宽高随之变化；相同值不处理，无法修改的保持不变；其他页面无法调用', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490, scale: 1.5 }), specOf('a.clock')]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  const clock = r.open(host, 'a.clock');
  for (const w of [win, clock]) w.take();
  host.take();
  assert.deepEqual(r.pages.resize(win.id, 933, null), { width: 933, height: 490 });
  assert.deepEqual(win.take(), ['setContentSize 933x490']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 1400, height: 735 }]);
  assert.deepEqual(sizeOf(r, win.id), { width: 933, height: 490 });
  // 相同值不处理；无法修改时返回当前宽高
  assert.deepEqual([r.pages.resize(win.id, 933.2, 490), r.pages.resize(win.id, 'wide', null), r.pages.resize(win.id, 4000, 4000)], [
    { width: 933, height: 490 }, { width: 933, height: 490 }, { width: 933, height: 490 },
  ]);
  assert.deepEqual([win.take(), host.take()], [[], []]);
  // 回到清单的宽高
  assert.deepEqual(r.pages.resize(win.id, null, null), { width: 1400, height: 490 });
  assert.deepEqual(win.take(), ['setContentSize 1400x490']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 2100, height: 735 }]);
  // 其他面板的页面不受影响；非面板页面无法调用；面板目录中仍为清单的宽高，不再发出通知
  assert.deepEqual([clock.take(), sizeOf(r, clock.id), r.pages.resize(999, 500, 300)], [[], { width: 480, height: 200 }, null]);
  assert.deepEqual([r.lists, r.pages.list.find(p => p.id === 'a.kb')?.width], [[['a.kb', 'a.clock']], 1400]);
});

test('页面修改过的宽高：离屏窗口的尺寸校准、被系统调整大小后的恢复均以其为准；页面重载、更换收帧方时保持不变；页面销毁后再次打开时恢复为清单的宽高', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490 })]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  r.pages.resize(win.id, 933, 490);
  win.take();
  // 绘制结果多出一个像素：按修改后的宽高缩小
  win.events.paint(frameOf(1n, 'frame', 934, 490));
  assert.deepEqual(win.take(), ['setContentSize 932x490']);
  win.size = [1400, 490];
  win.events.resized();
  assert.deepEqual(win.take(), ['setContentSize 932x490']);
  // 计划变了：重载，宽高照旧
  r.pages.sync([specOf('a.kb', { width: 1400, height: 490 }, { remotes: ['keyboard'] })]);
  assert.deepEqual([win.take(), sizeOf(r, win.id)], [['reload'], { width: 933, height: 490 }]);
  // 由另一进程打开：接管原页面，上报修改后的纹理像素
  const other = displayHost(5);
  assert.equal(r.open(other, 'a.kb'), win);
  assert.deepEqual(other.take()[0], { t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 933, height: 490 });
  // 关闭后重新打开：新窗口采用清单的宽高
  r.say(other, { t: 'pnClose', component: DISPLAY, id: 'a.kb', linger: false });
  const fresh = r.open(other, 'a.kb');
  assert.deepEqual([win.destroyed, fresh.spec.width, fresh.spec.height, sizeOf(r, fresh.id)], [true, 1400, 490, { width: 1400, height: 490 }]);
});

test('页面修改过的宽高：清单中的宽高变化时恢复为清单值；重建窗口(纹理倍数变化)时未超出上限的保持不变，超出上限的恢复为清单值', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490 })]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  r.pages.resize(win.id, 1900, 1000);
  win.take();
  host.take();
  // 倍数 1 → 1.5：1900×1000 超过纹理像素的上限，新窗口是清单的宽高
  r.pages.sync([specOf('a.kb', { width: 1400, height: 490, scale: 1.5 })]);
  const second = r.windows.at(-1);
  assert.ok(second && second !== win);
  assert.deepEqual([second.spec.width, second.spec.height, second.spec.scale], [1400, 490, 1.5]);
  // 改窄后倍数 1.5 → 2：放得下，新窗口照改后的宽高建，收帧方得到的是它的纹理像素
  r.pages.resize(second.id, 933, null);
  host.take();
  r.pages.sync([specOf('a.kb', { width: 1400, height: 490, scale: 2 })]);
  const third = r.windows.at(-1);
  assert.ok(third && third !== second);
  assert.deepEqual([third.spec.width, third.spec.height, sizeOf(r, third.id)], [933, 490, { width: 933, height: 490 }]);
  assert.deepEqual(host.take()[0], { t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 1866, height: 980 });
  third.take();
  // 清单中的宽高变化：恢复为清单值，页面重载
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 2 })]);
  assert.deepEqual([third.take(), sizeOf(r, third.id)], [['setContentSize 1000x350', 'reload'], { width: 1000, height: 350 }]);
  // 清单改成的宽高恰为页面改成的宽高：窗口大小不变，页面仍重载
  r.pages.resize(third.id, 900, 300);
  third.take();
  r.pages.sync([specOf('a.kb', { width: 900, height: 300, scale: 2 })]);
  assert.deepEqual([third.take(), sizeOf(r, third.id)], [['reload'], { width: 900, height: 300 }]);
});

test('窗口被关闭(窗口方式下由用户关闭)：销毁页面并注销，收帧方收到一次 gone', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock', 'window');
  win.take();
  host.take();
  win.events.closed();
  win.events.closed();
  assert.deepEqual([win.take(), r.dropped, r.pages.planOf(win.id)], [['destroy'], [win.id], null]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'gone', detail: 'closed' }]);
  // 再开是新的窗口
  assert.notEqual(r.open(host, 'a.clock', 'window'), win);
});

test('无法打开的页面：创建窗口出错、登记出错均返回 failed 并记录日志；登记出错的窗口予以销毁，不保留页面', () => {
  const r = rig();
  const host = displayHost();
  r.state.windowError = 'no gpu';
  r.say(host, { t: 'pnOpen', component: DISPLAY, id: 'a.clock', mode: 'frames' });
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'failed', detail: 'cannot open the page' }]);
  r.state.windowError = '';
  r.state.adoptError = 'not registered';
  r.say(host, { t: 'pnOpen', component: DISPLAY, id: 'a.clock', mode: 'frames' });
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'failed', detail: 'cannot open the page' }]);
  assert.deepEqual(r.windows.map(w => [w.destroyed, w.take()]), [[true, ['destroy']]]);
  assert.deepEqual(r.logs, ['error a.clock: panel page not opened: no gpu', 'error a.clock: panel page not opened: not registered']);
  assert.equal(r.pages.planOf(r.windows[0]?.id ?? 0), null);
  // 之后能正常开
  r.state.adoptError = '';
  r.open(host, 'a.clock');
  assert.equal(r.windows.length, 2);
});

test('外观通知和退出：sendAll 发给全部面板页面；stop 销毁全部页面、关掉进程句柄', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes')]);
  const host = displayHost();
  const clock = r.open(host, 'a.clock');
  const notes = r.open(host, 'a.notes', 'window');
  clock.events.paint(frameOf(1n));
  for (const w of [clock, notes]) w.sent.length = 0;
  const look = { dark: true, locale: 'ja' };
  r.pages.sendAll(PAGE_IPC.lookEvent, look);
  assert.deepEqual([clock.sent, notes.sent], [[[PAGE_IPC.lookEvent, look]], [[PAGE_IPC.lookEvent, look]]]);
  r.native.calls.length = 0;
  r.pages.stop();
  assert.deepEqual([clock.destroyed, notes.destroyed, r.native.calls], [true, true, ['close 700']]);
  assert.deepEqual(r.dropped.sort(), [clock.id, notes.id].sort());
  r.pages.sendAll(PAGE_IPC.lookEvent, look);
  assert.equal(clock.sent.length, 1);
});

// ---------- 画布页面 ----------

const OWNER = 'a.snap';      // 开画布页面的组件
const ENTRY = 'canvas.js';   // 它包里的入口
const SHEET = canvasId(OWNER, ENTRY);
const SHAPE = { width: 640, height: 360, scale: 1, fps: 30 };

const canvasPlanOf = (component = OWNER, entry = ENTRY, t = 1, config: Record<string, unknown> = {}): CanvasPlan => ({
  kind: 'canvas', id: component, component: { id: component, name: component, config, url: `fox://component/${component}/${entry}?t=${t}` }, remotes: ['notes'],
});

// 开画布页面的组件所在的进程(里面还有一个别的组件)
const ownerHost = (pid = 5555): FakeHost => new FakeHost(pid, [OWNER, 'a.other']);

// 面板目录里有一块面板，OWNER 的包里有 ENTRY 这个入口
function canvasRig(specs: PanelSpec[] = [specOf('a.clock')]): Rig {
  const r = rig(specs);
  r.canvases.set(SHEET, canvasPlanOf());
  return r;
}

// 一条 pnCanvas；over 里可以放不合格的值
const canvasAsk = (over: Record<string, unknown> = {}): Received<'pnCanvas'> => ({ t: 'pnCanvas', component: OWNER, entry: ENTRY, ...SHAPE, ...over });

// 使 host 中的组件打开其画布页面，返回该页当前的窗口
function openCanvas(r: Rig, host: FakeHost, over: Record<string, unknown> = {}): FakeWindow {
  const ask = canvasAsk(over);
  r.say(host, ask);
  const id = canvasId(ask.component, String(ask['entry']));
  const last = r.windows.findLast(w => w.spec.id === id && !w.destroyed);
  assert.ok(last, `no window for ${id}`);
  return last;
}

// host 收到的 pnState：「页面 id、状态、原因」
const statesOf = (host: FakeHost): unknown[][] => host.take().flatMap(m => (m.t === 'pnState' ? [[m.component, m.id, m.state, m.detail]] : []));

test('显示方给页面的消息：经页面 IPC 原样交给面板页面，画布页面不接收，不产生鼠标事件；不是普通数据的、超过大小上限的忽略', () => {
  const r = canvasRig([specOf('a.clock')]);
  const display = displayHost();
  const owner = ownerHost();
  const windows = { panel: r.open(display, 'a.clock'), canvas: openCanvas(r, owner) };
  const key = { kind: 'key', hand: 'right', key: 'low', down: true };
  const sent = [key, 'text', 7, null, [1, 2]];
  for (const data of [...sent, new Map(), { text: 'x'.repeat(SIGNAL_MAX) }]) {
    const event = { kind: 'signal', data };
    r.say(display, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event });
    r.say(owner, { t: 'pnInput', component: OWNER, id: SHEET, event });
  }
  // 没有 data 的不是普通数据
  r.say(display, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'signal' } });
  const got = (w: FakeWindow): unknown[][] => w.sent.filter(m => m[0] === PAGE_IPC.signalEvent);
  assert.deepEqual(got(windows.panel), sent.map(data => [PAGE_IPC.signalEvent, data]));
  assert.deepEqual(got(windows.canvas), []);
  assert.deepEqual([windows.panel.inputs, windows.canvas.inputs], [[], []]);
});

test('画布页面的宽高、倍数、帧率：宽高是 64–4096 的整数，倍数是 1、1.5、2，帧率是 1–60 的整数，纹理像素不超过上限；不合格的为 null', () => {
  assert.deepEqual(canvasShape({ width: 64, height: 64, scale: 1, fps: 1 }), { width: 64, height: 64, scale: 1, fps: 1 });
  assert.deepEqual(canvasShape({ width: 4096, height: 1024, scale: 1, fps: 60 }), { width: 4096, height: 1024, scale: 1, fps: 60 });
  assert.deepEqual(canvasShape({ width: 1024, height: 4096, scale: 1, fps: 30, extra: 1 } as { width: number; height: number; scale: number; fps: number }), { width: 1024, height: 4096, scale: 1, fps: 30 });
  // 纹理像素 = 宽 × 高 × 倍数²，上限 4 194 304
  assert.deepEqual(canvasShape({ width: 2048, height: 2048, scale: 1, fps: 30 }), { width: 2048, height: 2048, scale: 1, fps: 30 });
  assert.equal(canvasShape({ width: 2049, height: 2048, scale: 1, fps: 30 }), null);
  assert.deepEqual(canvasShape({ width: 1024, height: 1024, scale: 2, fps: 30 }), { width: 1024, height: 1024, scale: 2, fps: 30 });
  assert.equal(canvasShape({ width: 1025, height: 1024, scale: 2, fps: 30 }), null);
  assert.deepEqual(canvasShape({ width: 1365, height: 1365, scale: 1.5, fps: 30 }), { width: 1365, height: 1365, scale: 1.5, fps: 30 });
  assert.equal(canvasShape({ width: 1366, height: 1366, scale: 1.5, fps: 30 }), null);
  const bad: { width: unknown; height: unknown; scale: unknown; fps: unknown }[] = [
    { ...SHAPE, width: 63 }, { ...SHAPE, width: 4097 }, { ...SHAPE, height: 63 }, { ...SHAPE, height: 4097 },
    { ...SHAPE, width: 640.5 }, { ...SHAPE, height: '360' }, { ...SHAPE, width: null }, { ...SHAPE, height: undefined }, { ...SHAPE, width: Number.NaN },
    { ...SHAPE, scale: 3 }, { ...SHAPE, scale: 1.25 }, { ...SHAPE, scale: '1' }, { ...SHAPE, scale: undefined },
    { ...SHAPE, fps: 0 }, { ...SHAPE, fps: 61 }, { ...SHAPE, fps: 29.5 }, { ...SHAPE, fps: '30' }, { ...SHAPE, fps: undefined },
  ];
  for (const raw of bad) assert.equal(canvasShape(raw), null, JSON.stringify(raw));
});

test('打开画布页面：按给定的宽高、倍数创建离屏窗口(不发声)，登记为该组件的画布页面后加载其自身的源；设置帧率，返回纹理大小和状态并开始绘制', () => {
  const r = canvasRig();
  const host = ownerHost();
  const win = openCanvas(r, host, { width: 640, height: 360, scale: 1.5, fps: 24 });
  assert.deepEqual(win.spec, { id: 'a.snap/canvas.js', name: OWNER, mode: 'frames', width: 640, height: 360, scale: 1.5, sound: false, focusable: false });
  assert.deepEqual([r.canvased, r.adopted], [[[win.id, canvasPlanOf()]], []]);
  assert.deepEqual(r.trail, [`adopt ${win.id}: `]);   // 登记时窗口还什么都没做
  assert.deepEqual(win.take(), [
    'setContentSize 640x360', 'setFrameRate 24', 'loadURL fox://a.snap.canvas/canvas.html',
    'throttle false', 'startPainting', 'invalidate',
  ]);
  assert.deepEqual(host.take(), [
    { t: 'pnSize', component: OWNER, id: SHEET, width: 960, height: 540 },
    { t: 'pnState', component: OWNER, id: SHEET, state: 'loading' },
  ]);
  // 这一页的计划原样给页面；面板目录不受影响
  assert.deepEqual(r.pages.planOf(win.id), canvasPlanOf());
  assert.deepEqual([r.pages.list.map(p => p.id), r.lists], [['a.clock'], [['a.clock']]]);
  win.events.loaded();
  assert.deepEqual(host.take(), [{ t: 'pnState', component: OWNER, id: SHEET, state: 'ready' }]);
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, true]]);
  // 画布页面不能自行修改宽高(该能力仅属于面板页面)
  assert.equal(r.pages.resize(win.id, 800, 400), null);
  assert.deepEqual(win.take(), []);
});

test('打开画布页面：组件不在该进程中、包中无该入口、入口不是包内相对路径、宽高倍数或帧率不合格的均返回 failed，不创建窗口', () => {
  const r = canvasRig();
  const host = ownerHost();
  // 组件不在这个进程里：写一行警告(同样的 10 秒内只写一次)
  const stranger = new FakeHost(777, ['a.other']);
  for (let i = 0; i < 2; i++) {
    r.say(stranger, canvasAsk());
    assert.deepEqual(statesOf(stranger), [[OWNER, SHEET, 'failed', 'not in this process']]);
  }
  assert.deepEqual(r.logs, [`warn ${OWNER}: cannot open canvas page canvas.js: the component is not in this process`]);
  // 其他组件代为打开：发起组件即为页面所有者，不能代为打开
  r.say(host, canvasAsk({ component: 'a.other' }));
  assert.deepEqual(statesOf(host), [['a.other', 'a.other/canvas.js', 'failed', 'no such entry']]);
  // 包里没有这个入口
  r.say(host, canvasAsk({ entry: 'other.js' }));
  assert.deepEqual(statesOf(host), [[OWNER, 'a.snap/other.js', 'failed', 'no such entry']]);
  // 入口不是包内的相对路径
  for (const entry of ['../x.js', '/x.js', 'C:\\x.js', 'a//b.js', '']) {
    r.say(host, canvasAsk({ entry }));
    assert.deepEqual(statesOf(host), [[OWNER, `a.snap/${entry}`, 'failed', 'bad request']], entry);
  }
  // 宽高、倍数、帧率不合格：不自动修正为合格值
  for (const over of [{ width: 63 }, { height: 5000 }, { width: 640.5 }, { scale: 3 }, { fps: 0 }, { fps: 120 }, { width: 2049, height: 2048 }, { width: '640' }, { fps: undefined }]) {
    r.say(host, canvasAsk(over));
    assert.deepEqual(statesOf(host), [[OWNER, SHEET, 'failed', 'bad request']], JSON.stringify(over));
  }
  // 入口不是文字
  r.say(host, canvasAsk({ entry: null }));
  assert.deepEqual(statesOf(host), [[OWNER, '', 'failed', 'bad request']]);
  assert.deepEqual([r.windows.length, r.canvased, r.logs.length], [0, [], 1]);
});

test('打开画布页面不要求为显示方：显示方为其他组件时仍可打开；该组件打开目录中的面板仍被拒绝', () => {
  const r = canvasRig();
  const host = ownerHost();
  assert.equal(r.state.display, DISPLAY);
  const win = openCanvas(r, host);
  assert.equal(win.destroyed, false);
  host.take();
  r.say(host, { t: 'pnOpen', component: OWNER, id: 'a.clock', mode: 'frames' });
  assert.deepEqual(statesOf(host), [[OWNER, 'a.clock', 'failed', 'not the active display']]);
  // 没有显示方时也一样
  r.state.display = undefined;
  r.say(host, { t: 'pnClose', component: OWNER, id: SHEET, linger: false });
  assert.equal(openCanvas(r, host).destroyed, false);
  assert.equal(r.windows.length, 2);
});

test('画布页面仅接受打开它的组件：同一进程中其他组件发送的 pnClose、pnPaint、pnRelease、pnInput、pnFps、pnResize 均无效；其他进程以该组件 id 打开时被拒绝，原页面不变', () => {
  const r = canvasRig();
  const host = ownerHost();
  const win = openCanvas(r, host);
  const held = frameOf(1n);
  win.events.paint(held);
  win.take();
  host.take();
  const other = 'a.other';
  r.say(host, { t: 'pnPaint', component: other, id: SHEET, on: false });
  r.say(host, { t: 'pnRelease', component: other, id: SHEET, seq: 1 });
  r.say(host, { t: 'pnInput', component: other, id: SHEET, event: { kind: 'down', x: 1, y: 2 } });
  r.say(host, { t: 'pnFps', component: other, id: SHEET, fps: 5 });
  r.say(host, { t: 'pnResize', component: other, id: SHEET, width: 800, height: 400 });
  r.say(host, { t: 'pnClose', component: other, id: SHEET, linger: false });
  assert.deepEqual([win.take(), win.inputs, held.released, win.destroyed, host.take()], [[], [], 0, false, []]);
  // 别的进程(里面没有这个组件)
  const stranger = new FakeHost(777, [other]);
  r.say(stranger, canvasAsk());
  r.say(stranger, { t: 'pnClose', component: OWNER, id: SHEET, linger: false });
  assert.deepEqual(statesOf(stranger), [[OWNER, SHEET, 'failed', 'not in this process']]);
  assert.deepEqual([win.take(), win.destroyed, host.take(), r.windows.length], [[], false, [], 1]);
  // 打开它的组件发送的消息正常生效
  r.say(host, { t: 'pnInput', component: OWNER, id: SHEET, event: { kind: 'down', x: 10, y: 20 } });
  r.say(host, { t: 'pnFps', component: OWNER, id: SHEET, fps: 90 });
  r.say(host, { t: 'pnRelease', component: OWNER, id: SHEET, seq: 1 });
  assert.deepEqual([win.inputs, win.take(), held.released], [[{ type: 'mouseDown', x: 10, y: 20, button: 'left', clickCount: 1 }], ['setFrameRate 30'], 1]);
});

test('画布页面出帧：句柄复制到打开它的组件所在进程，帧的页面 id 为「组件 id/入口」；保留的帧超过 HELD_MAX 时释放最早的并发送 pnDrop；停止绘制时不交付', () => {
  const r = canvasRig();
  const host = ownerHost(5555);
  const win = openCanvas(r, host, { scale: 2 });
  host.take();
  const frames = Array.from({ length: HELD_MAX + 1 }, (_, i) => frameOf(BigInt(i + 1), 'frame', 1280, 720));
  win.events.paint(frames[0]);
  assert.deepEqual(r.native.calls, ['open 5555', 'dup 700 1']);
  assert.deepEqual(host.take(), [{ t: 'pnFrame', component: OWNER, id: SHEET, seq: 1, handle: '4242', width: 1280, height: 720 }]);
  for (const f of frames.slice(1)) win.events.paint(f);
  assert.deepEqual(host.take().map(m => [m.t, 'seq' in m ? m.seq : 0]), [['pnFrame', 2], ['pnFrame', 3], ['pnFrame', 4], ['pnDrop', 1], ['pnFrame', 5]]);
  assert.deepEqual(frames.map(f => f.released), [1, 0, 0, 0, 0]);
  r.say(host, { t: 'pnRelease', component: OWNER, id: SHEET, seq: 3 });
  assert.deepEqual(frames.map(f => f.released), [1, 0, 1, 0, 0]);
  // 指点事件的坐标按纹理倍数换成页面像素
  r.say(host, { t: 'pnInput', component: OWNER, id: SHEET, event: { kind: 'move', x: 200, y: 100, held: false } });
  assert.deepEqual(win.inputs, [{ type: 'mouseMove', x: 100, y: 50, modifiers: [] }]);
  // 停止绘制：不交付帧，页面收到通知
  win.take();
  win.sent.length = 0;
  r.say(host, { t: 'pnPaint', component: OWNER, id: SHEET, on: false });
  const idle = frameOf(9n);
  win.events.paint(idle);
  assert.deepEqual([win.take(), win.sent, idle.released, host.take()], [['stopPainting', 'throttle true'], [[PAGE_IPC.visibleEvent, false]], 1, []]);
});

test('入口路径仅接受唯一规范写法：带反斜杠或「.」段的返回 failed，即使包中存在该文件也不打开，同一文件不能打开为两页', () => {
  const r = canvasRig();
  const host = ownerHost();
  const inner = 'lib/sheet.js';
  for (const entry of [inner, './canvas.js', 'lib\\sheet.js', 'lib/./sheet.js', './lib/sheet.js', '.']) r.canvases.set(canvasId(OWNER, entry), canvasPlanOf(OWNER, entry));
  assert.deepEqual([ENTRY, inner, 'lib/a.b/sheet.min.js', '.hidden/x.js'].map(isCanvasEntry), [true, true, true, true]);
  for (const entry of ['./canvas.js', 'lib\\sheet.js', 'lib/./sheet.js', './lib/sheet.js', '.']) {
    assert.equal(isCanvasEntry(entry), false, entry);
    r.say(host, canvasAsk({ entry }));
    assert.deepEqual(statesOf(host), [[OWNER, `a.snap/${entry}`, 'failed', 'bad request']], entry);
  }
  assert.deepEqual([r.windows.length, r.canvased], [0, []]);
  // 规范写法正常打开
  const win = openCanvas(r, host, { entry: inner });
  assert.deepEqual([r.windows.length, win.spec.id, statesOf(host)], [1, `a.snap/${inner}`, [[OWNER, `a.snap/${inner}`, 'loading', undefined]]]);
});

test('同一入口仅一页：再次打开时不创建新窗口，复用原页面，大小和状态各发送一次，帧率采用本次请求的值；宽高不同时调整窗口；倍数不同或出过错时销毁重建', () => {
  const r = canvasRig();
  const host = ownerHost();
  const win = openCanvas(r, host);
  win.events.loaded();
  const held = frameOf(1n);
  win.events.paint(held);
  win.take();
  host.take();
  // 以相同参数再次打开
  assert.equal(openCanvas(r, host), win);
  assert.deepEqual([r.windows.length, held.released, win.take()], [1, 1, ['setFrameRate 30', 'throttle false', 'startPainting', 'invalidate']]);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 640, height: 360 }, { t: 'pnState', component: OWNER, id: SHEET, state: 'ready' }]);
  // 已用 pnFps 降低帧率：以相同参数再次打开，帧率恢复为本次请求的值
  r.say(host, { t: 'pnFps', component: OWNER, id: SHEET, fps: 5 });
  assert.deepEqual(win.take(), ['setFrameRate 5']);
  assert.equal(openCanvas(r, host), win);
  assert.deepEqual(win.take(), ['setFrameRate 30', 'throttle false', 'startPainting', 'invalidate']);
  host.take();
  // 宽高、帧率不同：改窗口，不重载；大小只发一次
  assert.equal(openCanvas(r, host, { width: 800, height: 450, fps: 10 }), win);
  assert.deepEqual(win.take(), ['setContentSize 800x450', 'setFrameRate 10', 'throttle false', 'startPainting', 'invalidate']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 800, height: 450 }, { t: 'pnState', component: OWNER, id: SHEET, state: 'ready' }]);
  // 帧率上限采用本次请求的值
  r.say(host, { t: 'pnFps', component: OWNER, id: SHEET, fps: 30 });
  assert.deepEqual(win.take(), ['setFrameRate 10']);
  // 计划变了(入口文件变了)：再开时重新登记并重载；状态只发一次
  r.canvases.set(SHEET, canvasPlanOf(OWNER, ENTRY, 2));
  assert.equal(openCanvas(r, host, { width: 800, height: 450, fps: 10 }), win);
  assert.deepEqual([win.take(), r.canvased.length, r.canvased[1]?.[1].component.url], [['setFrameRate 10', 'reload', 'throttle false', 'startPainting', 'invalidate'], 2, 'fox://component/a.snap/canvas.js?t=2']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 800, height: 450 }, { t: 'pnState', component: OWNER, id: SHEET, state: 'loading' }]);
  // 倍数不同：销毁重建，同一个收帧方不得到 gone
  const sharp = openCanvas(r, host, { scale: 2 });
  assert.notEqual(sharp, win);
  assert.deepEqual([win.destroyed, r.dropped, sharp.spec.scale, sharp.spec.width], [true, [win.id], 2, 640]);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 1280, height: 720 }, { t: 'pnState', component: OWNER, id: SHEET, state: 'loading' }]);
  // 出过错：销毁重建
  sharp.events.failed('boom');
  host.take();
  const fresh = openCanvas(r, host, { scale: 2 });
  assert.notEqual(fresh, sharp);
  assert.deepEqual([sharp.destroyed, r.windows.length, [...r.pages.errors]], [true, 3, []]);
});

test('修改画布页面的宽高(pnResize)：窗口调整大小并通知收帧方，尺寸校准重新进行；不合格的不修改并记录一条警告；面板页面不接受该消息', () => {
  const r = canvasRig();
  const host = ownerHost();
  const win = openCanvas(r, host);
  // 画出的比页面多 2 个像素：窗口设小 2 个像素
  win.events.paint(frameOf(1n, 'frame', 642, 360));
  win.take();
  host.take();
  win.events.paint(frameOf(2n, 'frame', 642, 360));
  r.say(host, { t: 'pnResize', component: OWNER, id: SHEET, width: 800, height: 400 });
  assert.deepEqual(win.take(), ['setContentSize 800x400']);
  assert.deepEqual(host.take().filter(m => m.t === 'pnSize'), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 800, height: 400 }]);
  // 被系统调整大小时恢复为新的宽高，不保留此前缩小的 2 个像素
  win.size = [1000, 500];
  win.events.resized();
  assert.deepEqual(win.take(), ['setContentSize 800x400']);
  assert.deepEqual(r.logs, [`warn ${OWNER}: canvas page canvas.js was resized to 1000×500 by the system, restored to 800×400`]);
  // 宽高相同时不处理
  r.say(host, { t: 'pnResize', component: OWNER, id: SHEET, width: 800, height: 400 });
  assert.deepEqual([win.take(), host.take().filter(m => m.t === 'pnSize')], [[], []]);
  // 不合格：纹理像素超限、超出范围、不是整数、不是数
  r.logs.length = 0;
  const bad: [unknown, unknown][] = [[2049, 2048], [63, 400], [800, 4097], [800.5, 400], ['800', 400], [null, 400]];
  for (const [width, height] of bad) r.say(host, { t: 'pnResize', component: OWNER, id: SHEET, width, height });
  assert.deepEqual([win.take(), host.take().filter(m => m.t === 'pnSize')], [[], []]);
  assert.deepEqual(r.logs, [`warn ${OWNER}: canvas page canvas.js not resized: the size is out of range`]);
  // 再开一次时窗口按新的宽高
  assert.equal(openCanvas(r, host, { width: 800, height: 400 }), win);
  assert.deepEqual(win.take(), ['setFrameRate 30', 'throttle false', 'startPainting', 'invalidate']);
  // 面板页面不接受 pnResize
  const display = displayHost();
  const clock = r.open(display, 'a.clock');
  clock.take();
  display.take();
  r.say(display, { t: 'pnResize', component: DISPLAY, id: 'a.clock', width: 800, height: 400 });
  assert.deepEqual([clock.take(), display.take(), sizeOf(r, clock.id)], [[], [], { width: 480, height: 200 }]);
});

test('画布页面的保留期：组件停用(pnClose 带 linger)或进程退出后停止绘制并保留 LINGER_MS，保留期内再次打开时复用原页面，到期销毁并注销；直接关闭的立即销毁', () => {
  const r = canvasRig();
  r.canvases.set(canvasId(OWNER, 'second.js'), canvasPlanOf(OWNER, 'second.js'));
  const host = ownerHost(5555);
  const win = openCanvas(r, host);
  const second = openCanvas(r, host, { entry: 'second.js' });
  win.events.loaded();
  const held = frameOf(1n);
  win.events.paint(held);
  for (const w of [win, second]) w.take();
  host.take();
  // 组件停用
  r.say(host, { t: 'pnClose', component: OWNER, id: SHEET, linger: true });
  assert.deepEqual([win.take(), win.destroyed, held.released, r.timers.map(t => [t.ms, t.cancelled])], [['stopPainting', 'throttle true'], false, 1, [[LINGER_MS, false]]]);
  // 释放后其发送的消息无效
  r.say(host, { t: 'pnPaint', component: OWNER, id: SHEET, on: true });
  assert.deepEqual(win.take(), []);
  // 保留期内再次打开：仍为原窗口，未重新加载
  assert.equal(openCanvas(r, host), win);
  assert.deepEqual([r.timers.map(t => t.cancelled), win.take(), r.canvased.length, r.restarted], [[true], ['setFrameRate 30', 'throttle false', 'startPainting', 'invalidate'], 2, []]);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 640, height: 360 }, { t: 'pnState', component: OWNER, id: SHEET, state: 'ready' }]);
  // 进程退出：两页均进入保留期；重启后的进程恢复使用原页面
  r.native.calls.length = 0;
  r.pages.hostGone(host);
  assert.deepEqual([win.take(), second.take(), r.native.calls], [['stopPainting', 'throttle true'], ['stopPainting', 'throttle true'], ['close 700']]);
  const again = ownerHost(6666);
  assert.equal(openCanvas(r, again), win);
  win.events.paint(frameOf(2n));
  assert.deepEqual(again.take().map(m => m.t), ['pnSize', 'pnState', 'pnFrame']);
  // 未被接管的页面到期后销毁并注销
  assert.deepEqual(r.timers.map(t => t.cancelled), [true, true, false]);
  r.timers[2]?.fn();
  assert.deepEqual([second.destroyed, win.destroyed, r.dropped], [true, false, [second.id]]);
  assert.equal(r.pages.planOf(second.id), null);
  // 直接关闭：立即销毁
  r.say(again, { t: 'pnClose', component: OWNER, id: SHEET, linger: false });
  assert.deepEqual([win.destroyed, r.dropped, r.timers.length], [true, [second.id, win.id], 3]);
});

test('组件变化：打开画布页面的组件已停用(或包中已无该入口)时销毁页面，收帧方收到 gone；计划变化的仅重载该页并重新登记；面板目录的通知不受影响', () => {
  const r = canvasRig();
  r.canvases.set(canvasId(OWNER, 'second.js'), canvasPlanOf(OWNER, 'second.js'));
  const host = ownerHost();
  const win = openCanvas(r, host);
  const second = openCanvas(r, host, { entry: 'second.js' });
  for (const w of [win, second]) {
    w.events.loaded();
    w.take();
  }
  host.take();
  // 什么都没变
  r.pages.sync([specOf('a.clock')]);
  assert.deepEqual([win.take(), second.take(), host.take(), r.canvased.length, r.lists.length], [[], [], [], 2, 1]);
  // 设置变了：只重载这一页
  const next = canvasPlanOf(OWNER, ENTRY, 1, { mode: 'big' });
  r.canvases.set(SHEET, next);
  r.pages.sync([specOf('a.clock')]);
  assert.deepEqual([win.take(), second.take()], [['reload'], []]);
  assert.deepEqual([r.canvased.length, r.canvased[2], r.pages.planOf(win.id)], [3, [win.id, next], next]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: OWNER, id: SHEET, state: 'loading' }]);
  win.events.loaded();
  host.take();
  // 组件停用：销毁页面
  r.canvases.delete(SHEET);
  r.pages.sync([specOf('a.clock')]);
  assert.deepEqual([win.destroyed, second.destroyed, r.dropped], [true, false, [win.id]]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: OWNER, id: SHEET, state: 'gone', detail: 'removed' }]);
  // 此后无法打开
  r.say(host, canvasAsk());
  assert.deepEqual(statesOf(host), [[OWNER, SHEET, 'failed', 'no such entry']]);
  // 面板目录变了照常通知，画布页面不在目录里
  r.pages.sync([specOf('a.clock'), specOf('a.notes')]);
  assert.deepEqual([r.lists, second.destroyed, r.pages.list.map(p => p.id)], [[['a.clock'], ['a.clock', 'a.notes']], false, ['a.clock', 'a.notes']]);
});

test('画布页面的上限：一个组件最多 CANVAS_PER_OWNER 页，全部组件最多 CANVAS_PAGES_MAX 页；保留期里的也算，关掉一页后能再开', () => {
  assert.deepEqual([CANVAS_PER_OWNER, CANVAS_PAGES_MAX], [2, 8]);
  const r = rig();
  const owners = Array.from({ length: 5 }, (_, i) => `a.c${i}`);
  const host = new FakeHost(5555, owners);
  for (const c of owners) for (const e of ['one.js', 'two.js', 'three.js']) r.canvases.set(canvasId(c, e), canvasPlanOf(c, e));
  const first = owners[0] ?? '';
  const one = openCanvas(r, host, { component: first, entry: 'one.js' });
  openCanvas(r, host, { component: first, entry: 'two.js' });
  host.take();
  // 第 3 页
  r.say(host, canvasAsk({ component: first, entry: 'three.js' }));
  assert.deepEqual(statesOf(host), [[first, `${first}/three.js`, 'failed', 'too many pages']]);
  assert.deepEqual(r.logs, [`warn ${first}: cannot open canvas page three.js: 2 canvas pages of this component are open already`]);
  // 再次打开已打开的页面不计为新页面；保留期内的页面同样占用名额
  openCanvas(r, host, { component: first, entry: 'one.js' });
  r.say(host, { t: 'pnClose', component: first, id: `${first}/one.js`, linger: true });
  r.say(host, canvasAsk({ component: first, entry: 'three.js' }));
  assert.deepEqual([statesOf(host).at(-1), r.windows.length], [[first, `${first}/three.js`, 'failed', 'too many pages'], 2]);
  // 关掉一页后能开
  openCanvas(r, host, { component: first, entry: 'one.js' });
  r.say(host, { t: 'pnClose', component: first, id: `${first}/one.js`, linger: false });
  assert.equal(one.destroyed, true);
  openCanvas(r, host, { component: first, entry: 'three.js' });
  // 全部组件一共 8 页
  for (const c of owners.slice(1, 4)) for (const e of ['one.js', 'two.js']) openCanvas(r, host, { component: c, entry: e });
  assert.equal(r.windows.filter(w => !w.destroyed).length, 8);
  host.take();
  r.logs.length = 0;
  const last = owners[4] ?? '';
  r.say(host, canvasAsk({ component: last, entry: 'one.js' }));
  assert.deepEqual(statesOf(host), [[last, `${last}/one.js`, 'failed', 'too many pages']]);
  assert.deepEqual(r.logs, [`warn ${last}: cannot open canvas page one.js: 8 canvas pages are open already`]);
  r.say(host, { t: 'pnClose', component: first, id: `${first}/two.js`, linger: false });
  assert.equal(openCanvas(r, host, { component: last, entry: 'one.js' }).destroyed, false);
});

test('面板页面和画布页面的上限分别计算：面板页面达到 PANEL_PAGES_MAX 页时画布页面仍可打开，画布页面达到上限时面板仍可打开', () => {
  const ids = Array.from({ length: PANEL_PAGES_MAX + 1 }, (_, i) => `a.p${i}`);
  const r = rig(ids.map(id => specOf(id)));
  const owners = Array.from({ length: 4 }, (_, i) => `a.c${i}`);
  for (const c of owners) for (const e of ['one.js', 'two.js']) r.canvases.set(canvasId(c, e), canvasPlanOf(c, e));
  const display = displayHost();
  const host = new FakeHost(5555, owners);
  // 画布页面开满
  for (const c of owners) for (const e of ['one.js', 'two.js']) openCanvas(r, host, { component: c, entry: e });
  // 面板仍可打开至其自身上限
  for (const id of ids.slice(0, PANEL_PAGES_MAX)) r.open(display, id);
  assert.equal(r.windows.filter(w => !w.destroyed).length, CANVAS_PAGES_MAX + PANEL_PAGES_MAX);
  display.take();
  r.say(display, { t: 'pnOpen', component: DISPLAY, id: ids[PANEL_PAGES_MAX] ?? '', mode: 'frames' });
  assert.deepEqual(statesOf(display), [[DISPLAY, ids[PANEL_PAGES_MAX], 'failed', 'too many panels']]);
  // 面板页面已满时，关闭一张画布页面后可再打开一张
  const c0 = owners[0] ?? '';
  r.say(host, { t: 'pnClose', component: c0, id: `${c0}/one.js`, linger: false });
  assert.equal(openCanvas(r, host, { component: c0, entry: 'one.js' }).destroyed, false);
});

test('画布页面出错：记录在打开它的组件上，日志来源为该组件；同一组件的面板页面加载成功不清除画布页面的错误，各页面的错误分别清除', () => {
  // 这个组件自己也声明了一块面板
  const r = canvasRig([specOf(OWNER)]);
  const host = ownerHost();
  const display = displayHost();
  const sheet = openCanvas(r, host);
  host.take();
  sheet.events.failed('ERR_FILE_NOT_FOUND (-6)');
  assert.deepEqual(host.take(), [{ t: 'pnState', component: OWNER, id: SHEET, state: 'failed', detail: 'ERR_FILE_NOT_FOUND (-6)' }]);
  assert.deepEqual([[...r.pages.errors], r.state.failed], [[[OWNER, 'ERR_FILE_NOT_FOUND (-6)']], 1]);
  assert.deepEqual(r.logs, [`error ${OWNER}: canvas page canvas.js failed: ERR_FILE_NOT_FOUND (-6)`]);
  // 其面板页面加载成功：画布页面的错误仍保留
  const panel = r.open(display, OWNER);
  panel.events.loaded();
  assert.deepEqual([...r.pages.errors], [[OWNER, 'ERR_FILE_NOT_FOUND (-6)']]);
  // 面板页面也出错：组件显示最先出错页面的原因；画布页面重新打开成功后仅保留面板页面的错误
  panel.events.failed('panel boom');
  assert.deepEqual([...r.pages.errors], [[OWNER, 'ERR_FILE_NOT_FOUND (-6)']]);
  const fresh = openCanvas(r, host);
  assert.notEqual(fresh, sheet);
  assert.deepEqual([...r.pages.errors], [[OWNER, 'panel boom']]);
  fresh.events.failed('again');
  panel.events.loaded();
  assert.deepEqual([...r.pages.errors], [[OWNER, 'again']]);
  // 出错的画布页面关闭时一并清除错误
  r.say(host, { t: 'pnClose', component: OWNER, id: SHEET, linger: false });
  assert.deepEqual([...r.pages.errors], []);
  // 创建窗口出错、登记出错：返回 failed 并记录日志，不保留页面
  r.logs.length = 0;
  r.state.windowError = 'no gpu';
  r.say(host, canvasAsk());
  r.state.windowError = '';
  r.state.adoptError = 'no slot';
  r.say(host, canvasAsk());
  assert.deepEqual(statesOf(host).slice(-2), [[OWNER, SHEET, 'failed', 'cannot open the page'], [OWNER, SHEET, 'failed', 'cannot open the page']]);
  assert.deepEqual(r.logs, [`error ${OWNER}: canvas page canvas.js not opened: no gpu`, `error ${OWNER}: canvas page canvas.js not opened: no slot`]);
  assert.equal(r.windows.at(-1)?.destroyed, true);
});

test('外观通知和退出：sendAll 同样发给画布页面；stop 同时销毁画布页面', () => {
  const r = canvasRig();
  const host = ownerHost();
  const display = displayHost();
  const sheet = openCanvas(r, host);
  const clock = r.open(display, 'a.clock');
  for (const w of [sheet, clock]) w.sent.length = 0;
  const look = { dark: true, locale: 'ja' };
  r.pages.sendAll(PAGE_IPC.lookEvent, look);
  assert.deepEqual([sheet.sent, clock.sent], [[[PAGE_IPC.lookEvent, look]], [[PAGE_IPC.lookEvent, look]]]);
  r.pages.stop();
  assert.deepEqual([sheet.destroyed, clock.destroyed, r.dropped.sort()], [true, true, [sheet.id, clock.id].sort()]);
  assert.equal(r.pages.planOf(sheet.id), null);
});

// host 收到的 pnFrame 的序号
const framesOf = (host: FakeHost): number[] => host.take().flatMap(m => (m.t === 'pnFrame' ? [m.seq] : []));

test('VR 运行时要的面板页面：要它的是开这一页的显示方时，帧的句柄交给运行时、不进显示方的进程；回执后才释放，别的序号不理', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.events.loaded();
  host.take();
  win.take();
  // 要它的组件不是开这一页的：照旧交给进程
  r.pages.want([{ component: 'a.other', id: 'a.clock' }]);
  assert.deepEqual(win.take(), []);
  win.events.paint(frameOf(1n));
  assert.deepEqual([framesOf(host), r.runtime], [[1], []]);
  // 开这一页的显示方要它：在画的页面重画一帧，之后的帧交给运行时
  r.pages.want([{ component: DISPLAY, id: 'a.clock' }]);
  assert.deepEqual(win.take(), ['invalidate']);
  const frame = frameOf(0x1234n, 'frame', 960, 400);
  win.events.paint(frame);
  assert.deepEqual(r.runtime, [{ t: 'frame', id: 'a.clock', seq: 1, handle: String(0x1234), width: 960, height: 400, repaint: 0 }]);
  assert.deepEqual([framesOf(host), r.native.calls.filter(c => c.startsWith('dup')).length], [[], 1]);
  r.pages.runtimeRelease('a.clock', 9);
  r.pages.runtimeRelease('a.none', 1);
  assert.equal(frame.released, 0);
  r.pages.runtimeRelease('a.clock', 1);
  r.pages.runtimeRelease('a.clock', 1);
  assert.equal(frame.released, 1);
  // 显示方再次打开这一页：只重画一帧，帧仍交给运行时
  r.open(host, 'a.clock');
  assert.deepEqual(win.take(), ['throttle false', 'startPainting', 'invalidate']);
  host.take();
  // 名单里没有了：重画一帧，帧回到进程
  r.pages.want([]);
  assert.deepEqual(win.take(), ['invalidate']);
  win.events.paint(frameOf(5n));
  assert.deepEqual(framesOf(host), [2]);
  assert.equal(r.runtime.length, 1);
});

test('VR 运行时要的画布页面：要它的须是这一页所属的组件；停画时的帧照旧释放，不交给运行时', () => {
  const r = canvasRig();
  const host = ownerHost();
  const win = openCanvas(r, host);
  win.events.loaded();
  host.take();
  r.pages.want([{ component: 'a.other', id: SHEET }, { component: OWNER, id: 'a.clock' }]);
  win.events.paint(frameOf(1n));
  assert.deepEqual([framesOf(host), r.runtime.length], [[1], 0]);
  r.pages.want([{ component: OWNER, id: SHEET }]);
  win.events.paint(frameOf(2n));
  assert.deepEqual(r.runtime.map(m => (m.t === 'frame' ? m.seq : -1)), [1]);
  r.say(host, { t: 'pnPaint', component: OWNER, id: SHEET, on: false });
  const idle = frameOf(3n);
  win.events.paint(idle);
  assert.deepEqual([idle.released, r.runtime.length], [1, 1]);
});

test('画布页面的重画请求(pnRepaint)：页面重画一帧，此后交给 VR 运行时的帧带有这次的编号；停画时在恢复后画；换收帧方后作废；编号不合格的、面板页面均不处理', () => {
  const r = canvasRig();
  const host = ownerHost();
  const win = openCanvas(r, host);
  r.pages.want([{ component: OWNER, id: SHEET }]);
  // 页面画出一帧，返回它带有的编号
  const painted = (page: FakeWindow): number | undefined => {
    r.runtime.splice(0);
    page.events.paint(frameOf(1n));
    const [m] = r.runtime;
    if (m?.t !== 'frame') return undefined;
    r.pages.runtimeRelease(m.id, m.seq);
    return m.repaint;
  };
  const ask = (request: unknown): void => r.say(host, { t: 'pnRepaint', component: OWNER, id: SHEET, request });
  win.take();
  assert.equal(painted(win), 0);
  ask(3);
  assert.deepEqual([win.take(), painted(win), painted(win)], [['invalidate'], 3, 3]);
  for (const bad of [0, -1, 1.5, '4', null, undefined]) ask(bad);
  r.say(host, { t: 'pnRepaint', component: 'a.other', id: SHEET, request: 4 });
  assert.deepEqual([win.take(), painted(win)], [[], 3]);
  // 停画时不要求窗口重画，恢复绘制时画的一帧带有编号
  r.say(host, { t: 'pnPaint', component: OWNER, id: SHEET, on: false });
  win.take();
  ask(5);
  assert.deepEqual([win.take(), painted(win)], [[], undefined]);
  r.say(host, { t: 'pnPaint', component: OWNER, id: SHEET, on: true });
  assert.deepEqual([win.take(), painted(win)], [['throttle false', 'startPainting', 'invalidate'], 5]);
  // 再次打开：之前的请求不再计入
  assert.equal(openCanvas(r, host), win);
  assert.equal(painted(win), 0);
  // 面板页面
  const display = displayHost();
  const clock = r.open(display, 'a.clock');
  r.pages.want([{ component: DISPLAY, id: 'a.clock' }]);
  clock.take();
  r.say(display, { t: 'pnRepaint', component: DISPLAY, id: 'a.clock', request: 6 });
  assert.deepEqual([clock.take(), painted(clock)], [[], 0]);
});

test('VR 运行时一页已有上限数的帧没回执时，新来的帧直接释放、不交给它，写一行警告；线程没了时释放全部没回执的帧，之后的帧回到进程', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  host.take();
  r.pages.want([{ component: DISPLAY, id: 'a.clock' }]);
  const frames = Array.from({ length: HELD_MAX + 2 }, (_, i) => frameOf(BigInt(i + 1)));
  for (const f of frames) win.events.paint(f);
  assert.deepEqual(frames.map(f => f.released), [...Array<number>(HELD_MAX).fill(0), 1, 1]);
  assert.equal(r.runtime.length, HELD_MAX);
  assert.deepEqual(r.logs, ['warn a.clock: panel page frames are not released by the VR runtime, skipping new frames']);
  r.pages.runtimeGone();
  assert.ok(frames.every(f => f.released === 1));
  r.pages.runtimeRelease('a.clock', 1);
  assert.equal(frames[0]?.released, 1, '线程没了之后的回执不理');
  win.events.paint(frameOf(9n));
  assert.deepEqual(framesOf(host), [1]);
  assert.equal(r.runtime.length, HELD_MAX);
});

test('VR 运行时要的页面没了：告诉运行时，它没回执的帧等回执后释放；名单里没有的页面不发；同一个 id 重开的页面照常交帧', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes')]);
  const host = displayHost();
  const clock = r.open(host, 'a.clock');
  r.open(host, 'a.notes');
  r.pages.want([{ component: DISPLAY, id: 'a.clock' }]);
  const frame = frameOf(1n);
  clock.events.paint(frame);
  r.runtime.splice(0);
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: false });
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.notes', linger: false });
  assert.deepEqual(r.runtime, [{ t: 'gone', id: 'a.clock' }]);
  assert.equal(frame.released, 0);
  // 重开同一块面板：新的帧序号接着往后，旧帧的回执照样释放旧帧
  const again = r.open(host, 'a.clock');
  const next = frameOf(2n);
  again.events.paint(next);
  assert.deepEqual(r.runtime.at(-1), { t: 'frame', id: 'a.clock', seq: 2, handle: '2', width: 480, height: 200, repaint: 0 });
  r.pages.runtimeRelease('a.clock', 1);
  assert.deepEqual([frame.released, next.released], [1, 0]);
  // 退出时销毁页面也不释放运行时手里的帧，线程退出后统一释放
  r.pages.stop();
  assert.equal(next.released, 0);
  r.pages.runtimeGone();
  assert.equal(next.released, 1);
});
