import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANVAS_PAGES_MAX, CANVAS_PER_OWNER, canvasShape, HELD_MAX, LINGER_MS, PANEL_PAGES_MAX, PanelPages, pageSize, parseInput, planIds, toInputEvents,
  type PageEvents, type PageInputEvent, type PageWindow, type PanelHost, type PanelSpec, type PanelWindowSpec, type SharedFrame,
} from '../src/main/panels.ts';
import { canvasId, isCanvasEntry, type PanelMode, type PanelRequest, type ToProcess } from '../src/shared/host-protocol.ts';
import { PAGE_IPC, type CanvasPlan, type PageSize, type PanelInfo, type PanelPlan } from '../src/shared/types.ts';

// 假的面板窗口：记下对它做的每件事、发给页面的 IPC 和输入事件；窗口的事件由测试调 events 里的函数触发
class FakeWindow implements PageWindow {
  readonly id: number;
  readonly spec: PanelWindowSpec;
  readonly events: PageEvents;
  readonly calls: string[] = [];
  readonly sent: unknown[][] = [];
  readonly inputs: PageInputEvent[] = [];
  size: number[];
  destroyed = false;

  constructor(id: number, spec: PanelWindowSpec, events: PageEvents) {
    this.id = id;
    this.spec = spec;
    this.events = events;
    this.size = [spec.width, spec.height];
  }

  // 取走已经记下的调用
  take(): string[] {
    return this.calls.splice(0);
  }

  loadURL(url: string): void { this.calls.push(`loadURL ${url}`); }
  reload(): void { this.calls.push('reload'); }
  destroy(): void {
    this.calls.push('destroy');
    this.destroyed = true;
  }
  show(): void { this.calls.push('show'); }
  hide(): void { this.calls.push('hide'); }
  setContentSize(width: number, height: number): void {
    this.calls.push(`setContentSize ${width}x${height}`);
    this.size = [width, height];
  }
  getContentSize(): number[] { return [...this.size]; }
  sendInputEvent(e: PageInputEvent): void { this.inputs.push(e); }
  startPainting(): void { this.calls.push('startPainting'); }
  stopPainting(): void { this.calls.push('stopPainting'); }
  invalidate(): void { this.calls.push('invalidate'); }
  setFrameRate(fps: number): void { this.calls.push(`setFrameRate ${fps}`); }
  setBackgroundThrottling(on: boolean): void { this.calls.push(`throttle ${on}`); }
  send(channel: string, ...args: unknown[]): void { this.sent.push([channel, ...args]); }
}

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

// 页面画出的一帧：released 记下放掉了几次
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
  anchor: 'world', spawn: 'front', glance: false, keep: false, ...over,
});

const planOf = (id: string, over: Partial<PanelPlan> = {}): PanelPlan => ({
  kind: 'panel', id, size: { width: 480, height: 200 },
  root: { id, name: id, config: {}, url: `fox://component/${id}/panel.js?t=1` },
  parts: {}, services: [], remotes: [], skin: null, sound: false, focusable: true, preview: false, ...over,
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
  canvases: Map<string, CanvasPlan>;         // 画布页面的 id → 它要加载的东西；没有的开不了
  dropped: number[];                         // 注销的页面
  trail: string[];                           // 登记和注销各发生在窗口的哪些操作之后：「adopt 页面: 操作,…」「dropped 页面: 操作,…」
  restarted: number[];                       // 报了重新加载的页面
  lists: string[][];                         // 通知出去的面板目录(各项的 id)
  native: { calls: string[]; process: bigint | null; copied: bigint | null; fail: string };   // 句柄操作：记下调用；process = 打开进程的结果，copied = 复制的结果，fail 不空时复制抛这个错
  state: { display: string | undefined; failed: number; adoptError: string; windowError: string; dropError: string; now: number };
  // 以 host 的身份发一条消息
  say(host: FakeHost, m: PanelRequest): void;
  // 让 host 里的显示方开一块面板，回这块面板当前的窗口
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
  return { pages, windows, timers, logs, adopted, canvased, canvases, dropped, trail, restarted, lists, native, state, say, open };
}

// 一个面板页面(webContents 的 id)的计划；没有这一页、不是面板页面时为 null
function panelPlan(r: Rig, page: number): PanelPlan | null {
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

test('指点事件的收窄：种类不认识、坐标不是有限的数、滚轮缺滚动量的都不收；多出来的字段丢掉', () => {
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

test('开页面：只有当前生效的显示方、在它所在的进程里能开；别的组件、别的进程、不在目录里的面板、不认识的显示方式都回 failed，不建窗口', () => {
  const r = rig();
  const host = displayHost();
  const refused = (h: FakeHost, m: Record<string, unknown>): unknown => {
    r.say(h, { t: 'pnOpen', ...m } as PanelRequest);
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
  assert.deepEqual(refused(host, { component: 5, id: 'a.clock', mode: 'frames' }), ['a.clock', 'failed', 'bad request']);
  // 没有显示方时谁都开不了
  r.state.display = undefined;
  assert.deepEqual(refused(host, { component: DISPLAY, id: 'a.clock', mode: 'frames' }), ['a.clock', 'failed', 'not the active display']);
  // 面板 id 不是字符串的消息丢掉
  r.say(host, { t: 'pnOpen', component: DISPLAY, id: 7, mode: 'frames' } as unknown as PanelRequest);
  assert.deepEqual(host.take(), []);
  assert.equal(r.windows.length, 0);
  // 冒开的写警告，记在发起的组件名下；同样的 10 秒内只写一次
  assert.deepEqual(r.logs, [
    'warn a.other: cannot open panel a.clock: only the active display component can open panel pages',
    `warn ${DISPLAY}: cannot open panel a.clock: only the active display component can open panel pages`,
  ]);
  // 换了显示方：新的能开，旧的不能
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

test('开离屏页面：按清单的尺寸、倍数、出不出声建窗口，先登记再加载；建好马上按页面尺寸设一次大小、设帧率，加载这块面板自己的源；回纹理大小和状态，开始画', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490, scale: 1.5, fps: 60, name: { en: 'Keyboard' } }, { sound: true, remotes: ['keyboard'] })]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  assert.deepEqual(win.spec, { id: 'a.kb', name: { en: 'Keyboard' }, mode: 'frames', width: 1400, height: 490, scale: 1.5, sound: true, focusable: true });
  assert.deepEqual(r.adopted, [[win.id, 'a.kb', ['a.kb']]]);
  assert.deepEqual(r.trail, [`adopt ${win.id}: `]);   // 登记时窗口还什么都没做
  assert.deepEqual(win.take(), [
    'setContentSize 1400x490', 'setFrameRate 60', 'loadURL fox://a.kb.panel/panel.html',
    'throttle false', 'startPainting', 'invalidate',
  ]);
  assert.deepEqual(host.take(), [
    { t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 2100, height: 735 },
    { t: 'pnState', component: DISPLAY, id: 'a.kb', state: 'loading' },
  ]);
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, true]]);
  // 页面取计划：是这块面板的，宽高是这一页的，不是窗口方式
  assert.deepEqual(r.pages.planOf(win.id), planOf('a.kb', { size: { width: 1400, height: 490 }, sound: true, remotes: ['keyboard'] }));
  assert.equal(r.pages.planOf(999), null);
  assert.deepEqual([r.logs, r.timers.length, r.dropped], [[], 0, []]);
});

test('同一块面板只开一页：同一个进程再开一次不建新窗口，重发大小和状态并重画一帧', () => {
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
  // 之前交出去的帧放掉了
  assert.equal(frame.released, 1);
  assert.equal(r.adopted.length, 1);
});

test('同一块面板只开一页：显示方换到别的进程来开时接走原页面，前一个进程得到 gone，它之后发的消息不算', () => {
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

test('出帧：句柄复制进收帧的进程交过去，进程句柄每个进程只打开一次；宽高是这一帧纹理的像素', () => {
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
  // 用完放掉：核心才放掉这一帧；放两次、放没有的帧不出错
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

test('出帧：没有画面的事件、别的层的帧、没有句柄的帧、复制不了的帧都放掉不交；复制出错只写一行警告', () => {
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
  // 进程打不开
  const other = rig();
  other.native.process = null;
  const w2 = other.open(displayHost(4321), 'a.clock');
  const shut = frameOf(3n);
  w2.events.paint(shut);
  w2.events.paint(frameOf(4n));
  assert.equal(shut.released, 1);
  assert.deepEqual(other.native.calls, ['open 4321', 'open 4321']);
  // 进程没在跑
  host.pid = undefined;
  const idle = frameOf(5n);
  win.events.paint(idle);
  assert.equal(idle.released, 1);
  host.pid = 4321;
  // 复制抛出异常：放掉，警告同样的 10 秒内只写一次
  r.native.fail = 'access denied';
  const thrown = [frameOf(6n), frameOf(7n)];
  for (const f of thrown) win.events.paint(f);
  assert.deepEqual(thrown.map(f => f.released), [1, 1]);
  assert.deepEqual(r.logs, ['warn a.clock: panel frame: access denied']);
  r.state.now += 10_000;
  win.events.paint(frameOf(8n));
  assert.equal(r.logs.length, 2);
  assert.deepEqual(host.take(), []);
  // 之后的帧照常交，帧号只算交出去的
  r.native.fail = '';
  r.native.copied = 9000n;
  win.events.paint(frameOf(9n));
  assert.deepEqual(host.take(), [{ t: 'pnFrame', component: DISPLAY, id: 'a.clock', seq: 1, handle: '9000', width: 480, height: 200 }]);
});

test('两块面板各有各的页面：帧号各算各的，还帧要说对面板、由收帧的进程来还；关掉一块时放掉它没还的帧，另一块不动', () => {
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
  // 帧号对上了别的面板、别的进程来还：都不放
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.notes', seq: 2 });
  r.say(displayHost(9), { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  assert.deepEqual([c1.released, c2.released, n1.released], [0, 0, 0]);
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  assert.deepEqual([c1.released, c2.released, n1.released], [1, 0, 0]);
  // 关掉一块：没还的帧放掉，注销在销毁窗口之前；另一块照常出帧、照常还
  r.trail.length = 0;
  clock.take();
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: false });
  assert.deepEqual([c1.released, c2.released, n1.released, clock.destroyed, notes.destroyed], [1, 1, 0, true, false]);
  assert.deepEqual(r.trail, [`dropped ${clock.id}: `]);
  assert.deepEqual(clock.take(), ['destroy']);
  // 关了之后还帧、再关都不管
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

test('注销出错：窗口照样销毁，页面拿掉，记一行警告', () => {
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

test('压帧上限：一页最多替收帧方压着 HELD_MAX 帧，再来一帧时放掉最早的并发 pnDrop', () => {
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
  // 收帧方放掉一帧之后有了空位，下一帧不淘汰
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 3 });
  win.events.paint(frames[HELD_MAX + 1]);
  assert.deepEqual(frames.map(f => f.released), [1, 0, 1, 0, 0, 0]);
  assert.deepEqual(host.take().map(m => m.t), ['pnFrame']);
  // 已经淘汰的帧再放不出错
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  assert.equal(frames[0]?.released, 1);
});

test('停画和恢复：停画后页面不出帧、放开后台节流，恢复时重画一帧；页面得到显示状态的通知；重复的要求不重复做', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.take();
  win.sent.length = 0;
  host.take();
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: false });
  assert.deepEqual(win.take(), ['stopPainting', 'throttle true']);
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, false]]);
  // 停画时到的帧放掉不交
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
  // 页面加载完时把当前的显示状态再告诉它一次
  win.sent.length = 0;
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: false });
  win.events.loaded();
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, false], [PAGE_IPC.visibleEvent, false]]);
});

test('帧率：不超过清单里的上限、不低于 1；不是数的不理', () => {
  const r = rig([specOf('a.clock', { fps: 30 })]);
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  win.take();
  for (const fps of [15, 90, 0, 12.6, Number.NaN, '10']) r.say(host, { t: 'pnFps', component: DISPLAY, id: 'a.clock', fps } as PanelRequest);
  assert.deepEqual(win.take(), ['setFrameRate 15', 'setFrameRate 30', 'setFrameRate 1', 'setFrameRate 13']);
});

test('指点事件：收帧方发来的换成页面像素交给页面；格式不对的丢掉', () => {
  const r = rig([specOf('a.clock', { scale: 2 })]);
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'move', x: 200, y: 100, held: false } });
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'down', x: 200, y: 100 } });
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'bad' } } as unknown as PanelRequest);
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

test('保留期：收帧的进程退出后页面停画并保留 LINGER_MS，关掉它的进程句柄；期间显示方再来开，接回原页面', () => {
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
  // 保留期里页面照常在：帧不交，状态照记
  win.events.paint(frameOf(2n));
  assert.deepEqual(host.take(), []);
  // 进程重启后显示方再开：还是那个窗口，计时取消，重新出帧。页面没有重新加载、没有重新登记：页面里的东西(输入框里没发出去的字)都还在
  const again = displayHost(5555);
  assert.equal(r.open(again, 'a.clock'), win);
  assert.equal(r.windows.length, 1);
  assert.deepEqual(r.timers.map(t => t.cancelled), [true]);
  assert.deepEqual(win.take(), ['throttle false', 'startPainting', 'invalidate']);
  assert.deepEqual([r.adopted.length, r.dropped, r.restarted, win.destroyed], [1, [], [], false]);
  assert.deepEqual(r.pages.planOf(win.id), planOf('a.clock'));
  assert.deepEqual(again.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.clock', width: 480, height: 200 }, { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'ready' }]);
  win.events.paint(frameOf(3n));
  assert.deepEqual(again.take().map(m => m.t), ['pnFrame']);
  // 取消了的计时到点也不销毁
  r.timers[0]?.fn();
  assert.equal(win.destroyed, false);
});

test('保留期：到期没人接的页面销毁并注销；显示方停用时放开的页面(pnClose 带 linger)同样保留，直接关的立即销毁', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes'), specOf('a.todo')]);
  const host = displayHost();
  const clock = r.open(host, 'a.clock');
  const notes = r.open(host, 'a.notes');
  const todo = r.open(host, 'a.todo');
  for (const w of [clock, notes, todo]) w.take();
  // 放开一页：保留
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.clock', linger: true });
  assert.deepEqual([clock.take(), clock.destroyed, r.timers.length], [['stopPainting', 'throttle true'], false, 1]);
  // 直接关一页：立即销毁，不起计时
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.notes', linger: false });
  assert.deepEqual([notes.take(), notes.destroyed, r.timers.length, r.dropped], [['destroy'], true, 1, [notes.id]]);
  // 进程退出：还归它的那一页也进保留期；已经放开的那一页不重新计时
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
  // 同一个进程换显示方式：不给它发 gone
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.clock', width: 480, height: 200 }, { t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'loading' }]);
  assert.equal(panelPlan(r, win.id)?.preview, true);
  // 停画 / 恢复 = 隐藏 / 显示窗口；页面同样得到通知
  win.sent.length = 0;
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: false });
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.clock', on: true });
  assert.deepEqual(win.take(), ['hide', 'show']);
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, false], [PAGE_IPC.visibleEvent, true]]);
  // 窗口方式下帧率不管、被改大小不管；指点事件按页面像素
  r.say(host, { t: 'pnFps', component: DISPLAY, id: 'a.clock', fps: 10 });
  win.size = [300, 100];
  win.events.resized();
  assert.deepEqual(win.take(), []);
  r.say(host, { t: 'pnInput', component: DISPLAY, id: 'a.clock', event: { kind: 'down', x: 30, y: 40 } });
  assert.deepEqual(win.inputs, [{ type: 'mouseDown', x: 30, y: 40, button: 'left', clickCount: 1 }]);
  // 旧窗口迟到的事件不算；迟到的帧放掉，不复制、不交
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

test('页面关掉之后它的窗口迟到的帧放掉：不复制句柄、不交给谁', () => {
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

test('换显示方式：别的进程用另一种方式来开时，前一个收帧方得到 gone，它手里的帧放掉，页面销毁重建', () => {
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

test('同一个进程里别的组件：它被拒的 pnOpen 之后发的 pnClose、pnPaint、pnRelease、pnInput、pnFps 都不算，生效显示方的页面不动', () => {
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
  // 没写组件的也不算
  r.say(host, { t: 'pnClose', id: 'a.clock', linger: false } as unknown as PanelRequest);
  assert.deepEqual([win.take(), win.inputs, win.destroyed, held.released, r.timers.length, r.dropped, host.take()], [[], [], false, 0, 0, [], []]);
  // 生效的显示方自己的照常
  r.say(host, { t: 'pnRelease', component: DISPLAY, id: 'a.clock', seq: 1 });
  assert.equal(held.released, 1);
});

test('同一个进程里换了显示方：新的显示方来开时接走原页面，前一个组件得到 gone，它之后发的消息不算', () => {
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

test('别的组件进程退出：不是它收帧的页面不动——照常画、不起保留期的计时、帧照常交；它的进程句柄关掉', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes')]);
  const host = displayHost(4321);
  const clock = r.open(host, 'a.clock');
  clock.events.loaded();
  // 另一个进程收过一帧(留下了进程句柄)，之后显示方换回 host 所在的进程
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

test('页面总数上限：同时最多 PANEL_PAGES_MAX 页，再开的回 failed；关掉一页后能再开；已经开着的面板再开不算新的一页', () => {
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
  // 开着的再开一次照常
  r.open(host, 'a.p0');
  assert.equal(r.windows.length, PANEL_PAGES_MAX);
  // 保留期里的页面也占名额；关掉一页后有了空位
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.p1', linger: true });
  r.say(host, { t: 'pnOpen', component: DISPLAY, id: extra, mode: 'frames' });
  assert.equal(r.windows.length, PANEL_PAGES_MAX);
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.p2', linger: false });
  r.open(host, extra);
  assert.equal(r.windows.length, PANEL_PAGES_MAX + 1);
});

test('组件变了：计划变了的只重载那一页并换成新计划的登记，别的页不动；计划没变什么都不做', () => {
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
  // 内容一样的新对象：不算变
  r.pages.sync([specOf('a.clock'), specOf('a.notes')]);
  assert.deepEqual([clock.take(), notes.take(), host.take(), r.adopted], [[], [], [], []]);
  // 一块面板的入口文件变了(地址里的修改时间)、多了一个服务
  const service = { id: 'a.ime', name: 'ime', config: {}, url: 'fox://component/a.ime/page.js?t=1' };
  const next = specOf('a.notes', {}, { root: { ...b.plan.root, url: 'fox://component/a.notes/panel.js?t=2' }, services: [service], remotes: ['keyboard'] });
  r.pages.sync([a, next]);
  assert.deepEqual([clock.take(), notes.take()], [[], ['reload']]);
  assert.deepEqual(r.adopted, [[notes.id, 'a.notes', ['a.notes', 'a.ime']]]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.notes', state: 'loading' }]);
  assert.deepEqual(r.pages.planOf(notes.id), next.plan);
  // 重载完了回到 ready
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

test('组件变了：面板不在目录里的页面销毁，收帧方得到 gone；之后这块面板开不了', () => {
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
  // 保留期里的页面被拿掉时不用通知谁，到点的计时也不出错
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.notes', linger: true });
  r.pages.sync([]);
  assert.deepEqual([notes.destroyed, host.take(), r.timers.map(t => t.cancelled)], [true, [], [true]]);
  r.timers[0]?.fn();
});

test('组件变了：页面尺寸变了改窗口大小并告诉收帧方；帧率上限变了跟着设；纹理倍数或出不出声变了重建窗口，收帧方和画不画照旧', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490, scale: 2, fps: 60 })]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  win.take();
  host.take();
  // 尺寸(计划里的尺寸跟着变，页面重载)
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 2, fps: 60 }, { size: { width: 1000, height: 350 } })]);
  assert.deepEqual(win.take(), ['setContentSize 1000x350', 'reload']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 2000, height: 700 }]);
  // 帧率上限
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 2, fps: 30 }, { size: { width: 1000, height: 350 } })]);
  assert.deepEqual([win.take(), host.take()], [['setFrameRate 30'], []]);
  // 倍数：重建，新窗口按新的倍数；同一个收帧方接着收
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.kb', on: false });
  win.take();
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 1, fps: 30 }, { size: { width: 1000, height: 350 } })]);
  const rebuilt = r.windows.at(-1);
  assert.ok(rebuilt && rebuilt !== win);
  assert.deepEqual([win.destroyed, rebuilt.spec.scale, r.windows.length], [true, 1, 2]);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 1000, height: 350 }, { t: 'pnState', component: DISPLAY, id: 'a.kb', state: 'loading' }]);
  // 重建之前停着画：重建后还是停着
  assert.deepEqual(rebuilt.take().slice(-2), ['stopPainting', 'throttle true']);
  const late = frameOf(1n);
  rebuilt.events.paint(late);
  assert.equal(late.released, 1);
  // 出不出声
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 1, fps: 30 }, { size: { width: 1000, height: 350 }, sound: true })]);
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
  // 变回去：窗口方式的再重建一次
  r.pages.sync([specOf('a.kb'), specOf('a.clock', {}, { focusable: false })]);
  assert.deepEqual([rebuilt.destroyed, r.windows.at(-1)?.spec.focusable, r.windows.length, offscreen.take()], [true, true, 4, []]);
});

test('组件变了：保留期里的页面要重建时只销毁，不建新窗口(没有人收帧的离屏窗口不空画)；显示方再来开时按新的清单建', () => {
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
  // 取消了的计时到点不出错；之前的收帧方的消息不算
  r.timers[0]?.fn();
  r.say(host, { t: 'pnPaint', component: DISPLAY, id: 'a.kb', on: true });
  assert.equal(r.windows.length, 1);
  const fresh = r.open(displayHost(5), 'a.kb');
  assert.deepEqual([fresh.spec.scale, r.windows.length], [1.5, 2]);
});

test('面板目录：变了才通知出去；页面的计划变了目录没变时不通知', () => {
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

test('加载失败和渲染进程退出：收帧方得到 failed 和原因，记进这块面板的错误并写日志；加载好了清掉；显示方再开时重建窗口', () => {
  const r = rig([specOf('a.clock'), specOf('a.notes')]);
  const host = displayHost();
  const win = r.open(host, 'a.clock');
  host.take();
  win.events.failed('ERR_FILE_NOT_FOUND (-6)');
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'failed', detail: 'ERR_FILE_NOT_FOUND (-6)' }]);
  assert.deepEqual([...r.pages.errors], [['a.clock', 'ERR_FILE_NOT_FOUND (-6)']]);
  assert.deepEqual([r.state.failed, r.logs], [1, ['error a.clock: panel page failed: ERR_FILE_NOT_FOUND (-6)']]);
  // 同样的错误再报一次不重复通知
  win.events.failed('ERR_FILE_NOT_FOUND (-6)');
  assert.deepEqual([host.take(), r.state.failed], [[], 1]);
  // 显示方再开：销毁重建，从加载开始；错误清掉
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
  // 组件变了重载这一页：重新加载好之后错误清掉
  r.pages.sync([specOf('a.clock', {}, { remotes: ['x'] }), specOf('a.notes')]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'loading' }]);
  again.events.loaded();
  assert.deepEqual([host.take(), [...r.pages.errors]], [[{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'ready' }], []]);
  // 出错的页面销毁时错误跟着清掉
  const notes = r.open(host, 'a.notes');
  notes.events.failed('boom');
  assert.equal(r.pages.errors.get('a.notes'), 'boom');
  r.say(host, { t: 'pnClose', component: DISPLAY, id: 'a.notes', linger: false });
  assert.deepEqual([...r.pages.errors], []);
});

test('页面自己重新加载：报给宿主(清掉它登记的总线频道)，状态回到 loading，加载完再回 ready', () => {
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

test('离屏窗口被系统改了大小：改回登记的尺寸，同一页只写一次警告；差几个像素不算', () => {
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

test('离屏页面画出的比登记的尺寸多几个像素：把窗口设小这么多；同一个大小的帧只比对一次，一页最多改两次；差得多的不动', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490 }), specOf('a.big', { width: 1400, height: 490, scale: 2 }), specOf('a.clock')]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  win.take();
  // 正好是登记的尺寸：不动
  win.events.paint(frameOf(1n, 'frame', 1400, 490));
  assert.deepEqual(win.take(), []);
  // 宽高各多 1 像素：窗口各设小 1；还在路上的同样大小的帧不算
  win.events.paint(frameOf(2n, 'frame', 1401, 491));
  win.events.paint(frameOf(3n, 'frame', 1401, 491));
  win.events.resized();
  assert.deepEqual([win.take(), r.logs], [['setContentSize 1399x489'], []]);
  // 设小之后画出的对上了：窗口不动；帧照常交给收帧方，宽高是帧的像素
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

  // 纹理是 2 倍的：按页面像素算；设小之后反而少了 1 像素的设回去，一页只改两次
  const big = r.open(host, 'a.big');
  big.take();
  big.events.paint(frameOf(6n, 'frame', 2802, 980));
  assert.deepEqual(big.take(), ['setContentSize 1399x490']);
  big.events.paint(frameOf(7n, 'frame', 2798, 980));
  assert.deepEqual(big.take(), ['setContentSize 1400x490']);
  big.events.paint(frameOf(8n, 'frame', 2802, 982));
  big.events.paint(frameOf(9n, 'frame', 2800, 980));
  assert.deepEqual(big.take(), []);

  // 差得多(窗口被系统夹小了)：不归这里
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

test('离屏页面的尺寸在清单里改了：按新的尺寸设窗口，之前为了对上画面设小的那一点不留，重新比对', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490 })]);
  const win = r.open(displayHost(), 'a.kb');
  win.take();
  win.events.paint(frameOf(1n, 'frame', 1401, 491));
  assert.deepEqual(win.take(), ['setContentSize 1399x489']);
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350 }, { size: { width: 1000, height: 350 } })]);
  assert.deepEqual(win.take(), ['setContentSize 1000x350', 'reload']);
  win.events.paint(frameOf(2n, 'frame', 1001, 350));
  assert.deepEqual(win.take(), ['setContentSize 999x350']);
});

test('页面要改成的宽高：null 是清单里的值，数取整并夹在 64–4096；不是数、少给了一项、纹理像素超过上限的不改', () => {
  const info = infoOf('a.kb', { width: 1400, height: 490, scale: 1.5 });
  assert.deepEqual(pageSize(info, null, null), { width: 1400, height: 490 });
  assert.deepEqual(pageSize(info, 932.6, null), { width: 933, height: 490 });
  assert.deepEqual(pageSize(info, 10, 9000), { width: 64, height: 4096 });
  assert.deepEqual([pageSize(info, '900', null), pageSize(info, NaN, 490), pageSize(info, Infinity, 490), pageSize(info, 900, undefined)], [null, null, null, null]);
  // 1.5 倍下 1900×1000 是 4 275 000 个纹理像素，超过上限；1 倍下放得下
  assert.equal(pageSize(info, 1900, 1000), null);
  assert.deepEqual(pageSize({ ...info, scale: 1 }, 1900, 1000), { width: 1900, height: 1000 });
});

test('页面改自己的宽高：窗口改大小，收帧方得到新的纹理像素，计划里的宽高跟着变；一样的不做，改不了的不动；别的页面调不了', () => {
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
  // 一样的不做；改不了的回现在的宽高
  assert.deepEqual([r.pages.resize(win.id, 933.2, 490), r.pages.resize(win.id, 'wide', null), r.pages.resize(win.id, 4000, 4000)], [
    { width: 933, height: 490 }, { width: 933, height: 490 }, { width: 933, height: 490 },
  ]);
  assert.deepEqual([win.take(), host.take()], [[], []]);
  // 回到清单的宽高
  assert.deepEqual(r.pages.resize(win.id, null, null), { width: 1400, height: 490 });
  assert.deepEqual(win.take(), ['setContentSize 1400x490']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 2100, height: 735 }]);
  // 别的面板的页面不受影响；不是面板页面的调不了；面板目录里还是清单的宽高，没有再通知
  assert.deepEqual([clock.take(), sizeOf(r, clock.id), r.pages.resize(999, 500, 300)], [[], { width: 480, height: 200 }, null]);
  assert.deepEqual([r.lists, r.pages.list.find(p => p.id === 'a.kb')?.width], [[['a.kb', 'a.clock']], 1400]);
});

test('页面改过的宽高：离屏窗口对尺寸、被系统改大小后改回都按它；页面重载、换收帧方时照旧；页面销毁后再开回到清单的宽高', () => {
  const r = rig([specOf('a.kb', { width: 1400, height: 490 })]);
  const host = displayHost();
  const win = r.open(host, 'a.kb');
  r.pages.resize(win.id, 933, 490);
  win.take();
  // 画出来多一个像素：按改后的宽高设小
  win.events.paint(frameOf(1n, 'frame', 934, 490));
  assert.deepEqual(win.take(), ['setContentSize 932x490']);
  win.size = [1400, 490];
  win.events.resized();
  assert.deepEqual(win.take(), ['setContentSize 932x490']);
  // 计划变了：重载，宽高照旧
  r.pages.sync([specOf('a.kb', { width: 1400, height: 490 }, { remotes: ['keyboard'] })]);
  assert.deepEqual([win.take(), sizeOf(r, win.id)], [['reload'], { width: 933, height: 490 }]);
  // 换一个进程来开：接走原页面，报的是改后的纹理像素
  const other = displayHost(5);
  assert.equal(r.open(other, 'a.kb'), win);
  assert.deepEqual(other.take()[0], { t: 'pnSize', component: DISPLAY, id: 'a.kb', width: 933, height: 490 });
  // 关掉再开：新窗口是清单的宽高
  r.say(other, { t: 'pnClose', component: DISPLAY, id: 'a.kb', linger: false });
  const fresh = r.open(other, 'a.kb');
  assert.deepEqual([win.destroyed, fresh.spec.width, fresh.spec.height, sizeOf(r, fresh.id)], [true, 1400, 490, { width: 1400, height: 490 }]);
});

test('页面改过的宽高：清单里的宽高变了回到清单的；重建窗口(纹理倍数变了)时放得下的照旧、放不下的回到清单的', () => {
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
  // 清单里的宽高变了：回到清单的(计划跟着变，页面重载)
  r.pages.sync([specOf('a.kb', { width: 1000, height: 350, scale: 2 }, { size: { width: 1000, height: 350 } })]);
  assert.deepEqual([third.take(), sizeOf(r, third.id)], [['setContentSize 1000x350', 'reload'], { width: 1000, height: 350 }]);
});

test('窗口被关掉(窗口方式下用户关的)：页面拿掉并注销，收帧方得到 gone；窗口不另外销毁', () => {
  const r = rig();
  const host = displayHost();
  const win = r.open(host, 'a.clock', 'window');
  win.take();
  host.take();
  win.events.closed();
  assert.deepEqual([win.take(), r.dropped, r.pages.planOf(win.id)], [[], [win.id], null]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: DISPLAY, id: 'a.clock', state: 'gone', detail: 'closed' }]);
  // 再开是新的窗口
  assert.notEqual(r.open(host, 'a.clock', 'window'), win);
});

test('开不了的页面：建窗口出错、登记出错都回 failed 并写日志；登记出错的窗口销毁，不留页面', () => {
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
const canvasAsk = (over: Record<string, unknown> = {}): PanelRequest => ({ t: 'pnCanvas', component: OWNER, entry: ENTRY, ...SHAPE, ...over }) as PanelRequest;

// 让 host 里的组件开它的画布页面，回这一页当前的窗口
function openCanvas(r: Rig, host: FakeHost, over: Record<string, unknown> = {}): FakeWindow {
  const ask = canvasAsk(over);
  r.say(host, ask);
  const id = ask.t === 'pnCanvas' ? canvasId(ask.component, ask.entry) : '';
  const last = r.windows.findLast(w => w.spec.id === id && !w.destroyed);
  assert.ok(last, `no window for ${id}`);
  return last;
}

// host 收到的 pnState：「页面 id、状态、原因」
const statesOf = (host: FakeHost): unknown[][] => host.take().flatMap(m => (m.t === 'pnState' ? [[m.component, m.id, m.state, m.detail]] : []));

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

test('开画布页面：按给的宽高、倍数建离屏窗口(不出声)，先登记成这个组件的画布页面再加载它自己的源；设帧率，回纹理大小和状态，开始画', () => {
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
  assert.deepEqual(win.sent, [[PAGE_IPC.visibleEvent, true], [PAGE_IPC.visibleEvent, true]]);
  // 画布页面自己改不了宽高(那是面板页面的)
  assert.equal(r.pages.resize(win.id, 800, 400), null);
  assert.deepEqual(win.take(), []);
});

test('开画布页面：组件不在这个进程里、包里没有这个入口、入口不是包内的相对路径、宽高倍数帧率不合格的都回 failed，不建窗口', () => {
  const r = canvasRig();
  const host = ownerHost();
  // 组件不在这个进程里：写一行警告(同样的 10 秒内只写一次)
  const stranger = new FakeHost(777, ['a.other']);
  for (let i = 0; i < 2; i++) {
    r.say(stranger, canvasAsk());
    assert.deepEqual(statesOf(stranger), [[OWNER, SHEET, 'failed', 'not in this process']]);
  }
  assert.deepEqual(r.logs, [`warn ${OWNER}: cannot open canvas page canvas.js: the component is not in this process`]);
  // 别的组件替它开：发起的组件就是页面的主人，替不了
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
  // 宽高、倍数、帧率不合格：不替它换成合格的值
  for (const over of [{ width: 63 }, { height: 5000 }, { width: 640.5 }, { scale: 3 }, { fps: 0 }, { fps: 120 }, { width: 2049, height: 2048 }, { width: '640' }, { fps: undefined }]) {
    r.say(host, canvasAsk(over));
    assert.deepEqual(statesOf(host), [[OWNER, SHEET, 'failed', 'bad request']], JSON.stringify(over));
  }
  // 组件 id、入口不是文字
  r.say(host, canvasAsk({ component: 5 }));
  r.say(host, canvasAsk({ entry: null }));
  assert.deepEqual(statesOf(host), [['', '', 'failed', 'bad request'], [OWNER, '', 'failed', 'bad request']]);
  assert.deepEqual([r.windows.length, r.canvased, r.logs.length], [0, [], 1]);
});

test('开画布页面不要求是显示方：显示方是别的组件时照样开得了；这个组件开目录里的面板仍然被拒', () => {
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

test('画布页面只认开它的组件：同一个进程里别的组件发的 pnClose、pnPaint、pnRelease、pnInput、pnFps、pnResize 都不算；别的进程用这个组件 id 来开被拒，原页面不动', () => {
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
  // 开它的组件发的照常算
  r.say(host, { t: 'pnInput', component: OWNER, id: SHEET, event: { kind: 'down', x: 10, y: 20 } });
  r.say(host, { t: 'pnFps', component: OWNER, id: SHEET, fps: 90 });
  r.say(host, { t: 'pnRelease', component: OWNER, id: SHEET, seq: 1 });
  assert.deepEqual([win.inputs, win.take(), held.released], [[{ type: 'mouseDown', x: 10, y: 20, button: 'left', clickCount: 1 }], ['setFrameRate 30'], 1]);
});

test('画布页面出帧：句柄复制进开它的组件所在的进程，帧的页面 id 是「组件 id/入口」；压着的帧超过 HELD_MAX 时放掉最早的并发 pnDrop；停画时不交', () => {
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
  // 停画：帧不交，页面得到通知
  win.take();
  win.sent.length = 0;
  r.say(host, { t: 'pnPaint', component: OWNER, id: SHEET, on: false });
  const idle = frameOf(9n);
  win.events.paint(idle);
  assert.deepEqual([win.take(), win.sent, idle.released, host.take()], [['stopPainting', 'throttle true'], [[PAGE_IPC.visibleEvent, false]], 1, []]);
});

test('入口路径只认一种写法：带反斜杠、「.」段的回 failed，包里有这个文件也不开，一个文件开不成两页', () => {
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
  // 唯一的那种写法照常开
  const win = openCanvas(r, host, { entry: inner });
  assert.deepEqual([r.windows.length, win.spec.id, statesOf(host)], [1, `a.snap/${inner}`, [[OWNER, `a.snap/${inner}`, 'loading', undefined]]]);
});

test('同一个入口只有一页：再开一次不建新窗口，接回原页面，大小和状态各发一次、帧率照这一次给的；宽高不同时改窗口；倍数不同或出过错时销毁重建', () => {
  const r = canvasRig();
  const host = ownerHost();
  const win = openCanvas(r, host);
  win.events.loaded();
  const held = frameOf(1n);
  win.events.paint(held);
  win.take();
  host.take();
  // 一样的再开一次
  assert.equal(openCanvas(r, host), win);
  assert.deepEqual([r.windows.length, held.released, win.take()], [1, 1, ['setFrameRate 30', 'throttle false', 'startPainting', 'invalidate']]);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 640, height: 360 }, { t: 'pnState', component: OWNER, id: SHEET, state: 'ready' }]);
  // 用 pnFps 调低过帧率：一样的再开一次，帧率回到这一次给的
  r.say(host, { t: 'pnFps', component: OWNER, id: SHEET, fps: 5 });
  assert.deepEqual(win.take(), ['setFrameRate 5']);
  assert.equal(openCanvas(r, host), win);
  assert.deepEqual(win.take(), ['setFrameRate 30', 'throttle false', 'startPainting', 'invalidate']);
  host.take();
  // 宽高、帧率不同：改窗口，不重载；大小只发一次
  assert.equal(openCanvas(r, host, { width: 800, height: 450, fps: 10 }), win);
  assert.deepEqual(win.take(), ['setContentSize 800x450', 'setFrameRate 10', 'throttle false', 'startPainting', 'invalidate']);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 800, height: 450 }, { t: 'pnState', component: OWNER, id: SHEET, state: 'ready' }]);
  // 帧率的上限跟着这一次给的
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

test('改画布页面的宽高(pnResize)：窗口改大小并告诉收帧方，对尺寸的微调重新来；不合格的不改并写一行警告；面板页面不认', () => {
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
  // 被系统改了大小时改回新的宽高，不带之前设小的那 2 个像素
  win.size = [1000, 500];
  win.events.resized();
  assert.deepEqual(win.take(), ['setContentSize 800x400']);
  assert.deepEqual(r.logs, [`warn ${OWNER}: canvas page canvas.js was resized to 1000×500 by the system, restored to 800×400`]);
  // 一样的宽高不做
  r.say(host, { t: 'pnResize', component: OWNER, id: SHEET, width: 800, height: 400 });
  assert.deepEqual([win.take(), host.take().filter(m => m.t === 'pnSize')], [[], []]);
  // 不合格：纹理像素超限、超出范围、不是整数、不是数
  r.logs.length = 0;
  const bad: [unknown, unknown][] = [[2049, 2048], [63, 400], [800, 4097], [800.5, 400], ['800', 400], [null, 400]];
  for (const [width, height] of bad) r.say(host, { t: 'pnResize', component: OWNER, id: SHEET, width, height } as PanelRequest);
  assert.deepEqual([win.take(), host.take().filter(m => m.t === 'pnSize')], [[], []]);
  assert.deepEqual(r.logs, [`warn ${OWNER}: canvas page canvas.js not resized: the size is out of range`]);
  // 再开一次时窗口按新的宽高
  assert.equal(openCanvas(r, host, { width: 800, height: 400 }), win);
  assert.deepEqual(win.take(), ['setFrameRate 30', 'throttle false', 'startPainting', 'invalidate']);
  // 面板页面不认 pnResize
  const display = displayHost();
  const clock = r.open(display, 'a.clock');
  clock.take();
  display.take();
  r.say(display, { t: 'pnResize', component: DISPLAY, id: 'a.clock', width: 800, height: 400 });
  assert.deepEqual([clock.take(), display.take(), sizeOf(r, clock.id)], [[], [], { width: 480, height: 200 }]);
});

test('画布页面的保留期：组件停用(pnClose 带 linger)或进程退出后停画保留 LINGER_MS，期间再开接回原页面，到期销毁并注销；直接关的立即销毁', () => {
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
  // 放开之后它发的消息不算
  r.say(host, { t: 'pnPaint', component: OWNER, id: SHEET, on: true });
  assert.deepEqual(win.take(), []);
  // 期间再开：还是那个窗口，没有重新加载
  assert.equal(openCanvas(r, host), win);
  assert.deepEqual([r.timers.map(t => t.cancelled), win.take(), r.canvased.length, r.restarted], [[true], ['setFrameRate 30', 'throttle false', 'startPainting', 'invalidate'], 2, []]);
  assert.deepEqual(host.take(), [{ t: 'pnSize', component: OWNER, id: SHEET, width: 640, height: 360 }, { t: 'pnState', component: OWNER, id: SHEET, state: 'ready' }]);
  // 进程退出：两页都进保留期；重启后的进程接回
  r.native.calls.length = 0;
  r.pages.hostGone(host);
  assert.deepEqual([win.take(), second.take(), r.native.calls], [['stopPainting', 'throttle true'], ['stopPainting', 'throttle true'], ['close 700']]);
  const again = ownerHost(6666);
  assert.equal(openCanvas(r, again), win);
  win.events.paint(frameOf(2n));
  assert.deepEqual(again.take().map(m => m.t), ['pnSize', 'pnState', 'pnFrame']);
  // 没人接的那一页到期销毁并注销
  assert.deepEqual(r.timers.map(t => t.cancelled), [true, true, false]);
  r.timers[2]?.fn();
  assert.deepEqual([second.destroyed, win.destroyed, r.dropped], [true, false, [second.id]]);
  assert.equal(r.pages.planOf(second.id), null);
  // 直接关：立即销毁
  r.say(again, { t: 'pnClose', component: OWNER, id: SHEET, linger: false });
  assert.deepEqual([win.destroyed, r.dropped, r.timers.length], [true, [second.id, win.id], 3]);
});

test('组件变了：开画布页面的组件不在用了(或包里没有这个入口了)的页面销毁，收帧方得到 gone；计划变了的只重载这一页并重新登记；面板目录的通知不受影响', () => {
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
  // 组件关了：页面销毁
  r.canvases.delete(SHEET);
  r.pages.sync([specOf('a.clock')]);
  assert.deepEqual([win.destroyed, second.destroyed, r.dropped], [true, false, [win.id]]);
  assert.deepEqual(host.take(), [{ t: 'pnState', component: OWNER, id: SHEET, state: 'gone', detail: 'removed' }]);
  // 之后开不了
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
  // 已经开着的再开不算新的一页；保留期里的也占着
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

test('面板页面和画布页面的上限各算各的：面板开满 PANEL_PAGES_MAX 页时画布页面照样能开，画布页面开满时面板照样能开', () => {
  const ids = Array.from({ length: PANEL_PAGES_MAX + 1 }, (_, i) => `a.p${i}`);
  const r = rig(ids.map(id => specOf(id)));
  const owners = Array.from({ length: 4 }, (_, i) => `a.c${i}`);
  for (const c of owners) for (const e of ['one.js', 'two.js']) r.canvases.set(canvasId(c, e), canvasPlanOf(c, e));
  const display = displayHost();
  const host = new FakeHost(5555, owners);
  // 画布页面开满
  for (const c of owners) for (const e of ['one.js', 'two.js']) openCanvas(r, host, { component: c, entry: e });
  // 面板照样开到它自己的上限
  for (const id of ids.slice(0, PANEL_PAGES_MAX)) r.open(display, id);
  assert.equal(r.windows.filter(w => !w.destroyed).length, CANVAS_PAGES_MAX + PANEL_PAGES_MAX);
  display.take();
  r.say(display, { t: 'pnOpen', component: DISPLAY, id: ids[PANEL_PAGES_MAX] ?? '', mode: 'frames' });
  assert.deepEqual(statesOf(display), [[DISPLAY, ids[PANEL_PAGES_MAX], 'failed', 'too many panels']]);
  // 面板开满时关掉一张画布页面后还能再开一张
  const c0 = owners[0] ?? '';
  r.say(host, { t: 'pnClose', component: c0, id: `${c0}/one.js`, linger: false });
  assert.equal(openCanvas(r, host, { component: c0, entry: 'one.js' }).destroyed, false);
});

test('画布页面出错：记在开它的组件上，日志的来源是这个组件；同一个组件的面板页面加载好了不清掉画布页面的错，各页的错各自清', () => {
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
  // 它的面板页面加载好了：画布页面的错还在
  const panel = r.open(display, OWNER);
  panel.events.loaded();
  assert.deepEqual([...r.pages.errors], [[OWNER, 'ERR_FILE_NOT_FOUND (-6)']]);
  // 面板页面也出错：组件上显示先出错的那一页的原因；画布页面重新开好后剩面板页面的
  panel.events.failed('panel boom');
  assert.deepEqual([...r.pages.errors], [[OWNER, 'ERR_FILE_NOT_FOUND (-6)']]);
  const fresh = openCanvas(r, host);
  assert.notEqual(fresh, sheet);
  assert.deepEqual([...r.pages.errors], [[OWNER, 'panel boom']]);
  fresh.events.failed('again');
  panel.events.loaded();
  assert.deepEqual([...r.pages.errors], [[OWNER, 'again']]);
  // 出错的画布页面关掉时错误跟着清掉
  r.say(host, { t: 'pnClose', component: OWNER, id: SHEET, linger: false });
  assert.deepEqual([...r.pages.errors], []);
  // 建窗口出错、登记出错：回 failed 并写日志，不留页面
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

test('外观通知和退出：sendAll 也发给画布页面；stop 连画布页面一起销毁', () => {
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
