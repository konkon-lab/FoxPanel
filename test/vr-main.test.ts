import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Caller, MainContext, PanelInfo, PanelsCalls, PanelsState, Served } from '@konkon-lab/foxpanel-sdk';
import { arrange } from '../components/steamvr/src/geometry.ts';
import { IDENTITY } from '../components/_shared/mat.ts';
import { mount, type Carry } from '../components/steamvr/src/main.ts';
import { readSettings } from '../components/steamvr/src/settings.ts';
import { EVENT_QUIT } from '../src/xr/native/structs.ts';
import { aimPose, squareHit } from '../src/xr/sim.ts';
import type { FakeOverlay, FakeVr } from '../src/xr/fake.ts';
import { configOf, optionsOf } from './component-config.ts';
import { ACTION, at, Bench, CLOCK, DEVICE, DOT, HEAD, HUD, info, KB, layerKey, LEFT, near, Page, PROBE, RIGHT, ROLE, SOURCE, TICK, type Side } from './vr-helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.join(ROOT, 'components', 'steamvr');
// 组件文件夹里的圆点图像
const POINTER_PNG = fs.readFileSync(path.join(DIR, 'pointer.png'));
const EPS = 1e-5;
const WHO: Caller = { component: 'a.list', where: 'panel' };
const STEADY = 200;   // 手停住后等指尖的滤波收敛的帧数：静止时截止 2 Hz，2 秒后的偏差远小于一个像素
// 组件的设置：清单的默认值，1 号快捷位指向键盘，不使用手柄输入
const CONFIG = configOf('components/steamvr', { quick1: 'a.kb', padPanel: '' });

// 假的上下文(面板目录、远程服务、组件数据、总线、状态栏)和真的运行时(假后端)，组件加载于其上
class Rig {
  readonly bench: Bench;
  readonly status: unknown[] = [];         // 上报给状态栏的项
  readonly opened: string[] = [];          // 开过的面板页面：「面板 id 显示方式」
  readonly pages: Page[] = [];             // 开过的面板页面，按次序
  readonly published: PanelsState[] = [];  // 发布的 panels 状态，按次序
  readonly served: string[] = [];          // 登记提供的远程服务
  readonly logs: string[] = [];            // 日志，带级别的写成 'warn: …'
  readonly reads: string[] = [];           // 从组件数据读过的键
  readonly writes: [string, unknown][] = [];   // 往组件数据写的键和值
  readonly carry: Carry = { layout: null };
  list: PanelInfo[] = [KB, CLOCK];         // 面板目录
  config: Record<string, unknown> = CONFIG;
  stored: unknown = null;                  // 组件数据里的布局
  readError: string | null = null;         // 读组件数据时的错误
  readonly files: string[] = [];           // 组件读过的文件
  pointerFile: Uint8Array | null = POINTER_PNG;   // 圆点图像文件的内容；null = 读不到
  active = true;                           // 远程服务 panels 的登记生效着没有(宿主告诉组件的)
  private impl: Served<PanelsCalls> | null = null;
  private readonly activeWatchers = new Set<(active: boolean) => void>();
  private readonly listWatchers = new Set<(list: readonly PanelInfo[]) => void>();
  private readonly busWatchers = new Map<string, (data: unknown) => void>();
  private disposers: (() => void)[] = [];  // 组件登记的清理函数
  private readonly t: TestContext;

  constructor(t: TestContext) {
    this.t = t;
    const clock = { now: 1000 };
    t.mock.method(performance, 'now', () => clock.now);
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    this.bench = new Bench(clock);
    this.bench.backend.setup = vr => {
      vr.hz = 100;
      vr.setPose(0, HEAD);
      for (const side of ['left', 'right'] as const) {
        vr.setRole(ROLE[side], DEVICE[side]);
        vr.setTip(DEVICE[side], IDENTITY);
        vr.setPose(DEVICE[side], side === 'left' ? LEFT : RIGHT);
      }
      vr.hit = (o, source, dir) => {
        const where = vr.where(o);
        return where ? squareHit(source, dir, where, o.meters) : null;
      };
    };
  }

  // 装上组件；布局读回来之后才开始
  async mount(): Promise<void> {
    const list = (): PanelInfo[] => this.list;
    const active = (): boolean => this.active;
    const ctx = {
      appDir: 'app',
      config: this.config,
      xr: this.bench.xr,
      log: (text: string, level?: string) => { this.logs.push(level ? `${level}: ${text}` : text); },
      panels: {
        get list() { return list(); },
        watch: (fn: (list: readonly PanelInfo[]) => void) => {
          this.listWatchers.add(fn);
          return () => { this.listWatchers.delete(fn); };
        },
        open: (id: string, mode: string) => {
          this.opened.push(`${id} ${mode}`);
          const item = this.list.find(p => p.id === id);
          const page = new Page(this.bench.frameOf(id), id, item?.width ?? 0, item?.height ?? 0);
          this.pages.push(page);
          return page;
        },
      },
      status: { set: (item: unknown) => { this.status.push(item); } },
      effect: (fn: () => () => void) => { this.disposers.push(fn()); },
      storage: {
        get: (key: string) => {
          this.reads.push(key);
          return this.readError === null ? Promise.resolve(this.stored) : Promise.reject(new Error(this.readError));
        },
        set: (key: string, value: unknown) => {
          this.writes.push([key, value]);
          return Promise.resolve();
        },
      },
      bus: {
        on: (channel: string, fn: (data: unknown) => void) => {
          this.busWatchers.set(channel, fn);
          return () => { this.busWatchers.delete(channel); };
        },
      },
      relay: {
        use: () => assert.fail('SteamVR 组件不用别的远程服务'),
        serve: (name: string, impl: Served<PanelsCalls>) => {
          this.served.push(name);
          this.impl = impl;
          return {
            get active() { return active(); },
            watch: (fn: (active: boolean) => void) => {
              this.activeWatchers.add(fn);
              return () => { this.activeWatchers.delete(fn); };
            },
            publish: (state: PanelsState) => { this.published.push(state); },
            close: () => undefined,
          };
        },
      },
    };
    mount(ctx as unknown as MainContext, {
      dir: DIR,
      carry: this.carry,
      read: file => {
        this.files.push(file);
        if (this.pointerFile === null) throw new Error('读不到文件');
        return this.pointerFile;
      },
    });
    await this.settle();
    this.frame();
  }

  // 等待读取组件数据的回调处理完毕
  async settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  // 卸载：组件自己的清理函数，再像宿主那样放掉取用
  unmount(): void {
    for (const d of this.disposers) d();
    this.disposers = [];
    this.listWatchers.clear();
    this.busWatchers.clear();
    this.activeWatchers.clear();
    for (const h of this.bench.handles) h.release();
  }

  // 宿主通知组件：远程服务 panels 的登记已生效 / 进入待命；值未变化时不通知
  activate(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    for (const fn of [...this.activeWatchers]) fn(on);
  }

  // 面板目录变了
  catalog(list: PanelInfo[]): void {
    this.list = list;
    for (const fn of [...this.listWatchers]) fn(list);
  }

  // 核心在总线上发的通知
  bus(channel: string, data: unknown): void {
    this.busWatchers.get(channel)?.(data);
  }

  get remote(): Served<PanelsCalls> {
    assert.ok(this.impl);
    return this.impl;
  }

  // 最近发布的 panels 状态
  get panels(): PanelsState {
    const state = this.published.at(-1);
    assert.ok(state);
    return state;
  }

  // 最近发布的状态里各块面板的「id 打开 显示」
  views(): string[] {
    return this.panels.panels.map(p => `${p.id} ${p.open} ${p.visible}`);
  }

  page(id = 'a.kb'): Page {
    const page = this.pages.findLast(p => p.id === id);
    assert.ok(page, `${id} 没开过页面`);
    return page;
  }

  get vr(): FakeVr {
    return this.bench.vr;
  }

  // 运行时连上 SteamVR 的次数
  get connects(): number {
    return this.bench.backend.vrs.length;
  }

  overlay(id: string): FakeOverlay | undefined {
    const o = this.bench.backend.vr?.find(layerKey(`panel.${id}`));
    return o && !o.destroyed ? o : undefined;
  }

  panel(id = 'a.kb'): FakeOverlay {
    const o = this.overlay(id);
    assert.ok(o, `${id} 没有悬浮窗口`);
    return o;
  }

  // 组件最近写给运行时的主动作集挡不挡游戏
  get blocking(): boolean | undefined {
    return this.bench.handles.at(-1)?.desired.sets.find(s => s.name === '/actions/main')?.block;
  }

  // 对 Vr 调 name 的各次参数
  args(name: string): (readonly unknown[])[] {
    return this.bench.backend.calls.filter(c => c.on === 'vr' && c.name === name).map(c => c.args);
  }

  // 过 ms 毫秒(时钟和定时器一起走)，不跑帧；运行时没连着时探测一次
  wait(ms: number): void {
    this.bench.clock.now += ms;
    for (const h of this.bench.handles) h.beat(this.bench.clock.now);
    this.t.mock.timers.tick(ms);
    if (!this.bench.runtime.live) this.bench.step();
  }

  // 过 n 个显示帧
  frame(n = 1): void {
    for (let i = 0; i < n; i++) {
      this.bench.clock.now += TICK;
      this.t.mock.timers.tick(TICK);
      this.bench.step();
    }
  }

  press(action: keyof typeof ACTION, side: Side, down: boolean): void {
    this.vr.press(ACTION[action], SOURCE[side], down);
  }

  // 按一下再松开，各占一帧，再等运行时照做
  tap(action: keyof typeof ACTION = 'toggle', side: Side = 'right'): void {
    this.press(action, side, true);
    this.frame();
    this.press(action, side, false);
    this.frame(3);
  }

  // 一只手指着一块面板纹理上 (x, y) 这个像素的正中，并停住等指尖的滤波收敛(STEADY 帧)
  aim(side: Side, id: string, x: number, y: number): void {
    const o = this.panel(id);
    const item = this.list.find(p => p.id === id);
    const where = this.vr.where(o);
    assert.ok(item && where);
    this.vr.setPose(DEVICE[side], aimPose(where, o.meters, item.height / item.width, (x + 0.5) / item.width, (y + 0.5) / item.height));
    this.frame(STEADY);
  }
}

// 装上并连上
async function mounted(t: TestContext, setup: (rig: Rig) => void = () => {}): Promise<Rig> {
  const rig = new Rig(t);
  setup(rig);
  await rig.mount();
  return rig;
}

// ---------- 装上和卸载 ----------

test('SteamVR 组件：布局读取完成后才登记远程服务 panels 并取用运行时；状态栏显示连接指示灯和显示中的面板数', async t => {
  const rig = new Rig(t);
  const waiting = rig.mount();
  assert.deepEqual([rig.reads, rig.served, rig.bench.acquired], [['layout'], [], []]);
  assert.deepEqual(rig.status, [{ led: 'idle', label: 'STEAMVR' }]);
  await waiting;
  assert.deepEqual([rig.served, rig.bench.acquired, rig.connects], [['panels'], [{ spaces: ['anchored'] }], 1]);
  assert.deepEqual(rig.status.slice(1), [{ led: 'ok', label: 'STEAMVR', value: '0' }]);   // 与上次相同的状态不重复上报
  // 圆点的图像：读组件文件夹里的 pointer.png，解出来的像素上传给运行时，两个圆点用它
  assert.deepEqual(rig.files, [path.join(DIR, 'pointer.png')]);
  rig.frame();
  assert.deepEqual([rig.vr.find(DOT.left)?.image?.width, rig.vr.find(DOT.right)?.image?.height], [128, 128]);
  assert.deepEqual([rig.panels.display, rig.panels.connected, rig.panels.stowed, rig.views()], ['SteamVR', true, true, ['a.kb true false', 'a.clock true false']]);

  rig.tap();
  assert.deepEqual(rig.opened, ['a.kb frames', 'a.clock frames']);
  assert.deepEqual(rig.status.at(-1), { led: 'ok', label: 'STEAMVR', value: '2' });
  rig.unmount();
  assert.deepEqual(rig.bench.runtime.users, []);
  assert.deepEqual(rig.status.at(-1), { led: 'idle', label: 'STEAMVR' });
  assert.deepEqual(rig.pages.map(p => [p.painting, p.closed]), [[false, false], [false, false]]);   // 卸载时页面不关：宿主放开页面并保留一段时间
});

test('SteamVR 组件：圆点图像无法读取或解码时记录一条错误，不上传图像，圆点照样建，连接照常进行', async t => {
  const missing = await mounted(t, r => { r.pointerFile = null; });
  assert.deepEqual(missing.logs.slice(0, 2), ['error: pointer image failed: 读不到文件', 'steamvr connected']);
  missing.frame();
  assert.deepEqual([missing.bench.handle.sent.filter(c => c.kind === 'image').length, missing.vr.find(DOT.left)?.image], [0, null]);
  missing.unmount();
  t.mock.restoreAll();
  t.mock.timers.reset();

  const broken = await mounted(t, r => { r.pointerFile = Buffer.alloc(64, 7); });   // 不是 PNG
  assert.deepEqual(broken.logs.slice(0, 2), ['error: pointer image failed: not a PNG file', 'steamvr connected']);
  broken.unmount();
});

test('SteamVR 组件：沿用已保存的布局(全局锁、常显、位置和宽度)；读取失败时记录一条警告，以空布局开始', async t => {
  const pose = at(0.2, 1.1, -0.7);
  const rig = await mounted(t, r => {
    r.stored = { locked: true, panels: { 'a.kb': { open: true, pinned: true, locked: false, meters: 1.1, pose }, 'a.clock': { open: false, pinned: false, locked: true, meters: null, pose: null } } };
  });
  rig.frame(3);
  assert.equal(rig.panel().visible, true);
  near(rig.panel().pose, pose, EPS);
  near([rig.panel().meters], [1.1], EPS);
  assert.deepEqual([rig.panels.locked, rig.views()], [true, ['a.kb true true', 'a.clock false false']]);
  assert.deepEqual(rig.panels.panels.map(p => [p.pinned, p.locked, p.meters]), [[true, false, 1.1], [false, true, 0.3]]);
  rig.unmount();
  t.mock.restoreAll();
  t.mock.timers.reset();

  const broken = await mounted(t, r => { r.readError = '读不了'; });
  assert.deepEqual(broken.logs.slice(0, 2), ['warn: cannot read layout: 读不了', 'steamvr connected']);
  assert.deepEqual(broken.views(), ['a.kb true false', 'a.clock true false']);
  broken.unmount();
});

test('SteamVR 组件：布局读取完成前卸载：不登记，也不取用', async t => {
  const rig = new Rig(t);
  const waiting = rig.mount();
  rig.unmount();
  await waiting;
  rig.frame(3);
  assert.deepEqual([rig.served, rig.bench.acquired, rig.status], [[], [], [{ led: 'idle', label: 'STEAMVR' }]]);
  assert.equal(rig.carry.layout, null);
});

// ---------- 设置 ----------

test('设置：挡游戏按键、快捷位、上限、求交方式照组件的设置；状态里的选项照设置给出', async t => {
  const rig = await mounted(t, r => {
    r.config = { ...CONFIG, blockInput: false, quick1: 'a.clock', quick2: 'a.kb', limit: 5, grabDelay: '0.4', stretch: false, snap: false, recenter: 'always', hitTest: 'native' };
  });
  assert.deepEqual(rig.panels.options, { blockInput: false, grabDelay: 0.4, stretch: false, snap: false, recenter: 'always' });
  assert.equal(rig.panels.limit, 5);
  rig.tap('quick1');
  assert.equal(rig.panel('a.clock').visible, true);
  assert.equal(rig.overlay('a.kb'), undefined);
  assert.deepEqual(rig.panels.panels.map(p => p.quick), [2, 1]);
  rig.aim('left', 'a.clock', 200, 100);
  for (let i = 0; i < 3; i++) {
    rig.frame();
    await rig.settle();
  }
  assert.equal(rig.blocking, false);                               // 指向面板时也不屏蔽
  assert.ok(rig.args('intersect').length > 0);                     // 求交由 SteamVR 计算
  assert.deepEqual(rig.page('a.clock').events.at(-1), 'move 200,100');
  rig.unmount();
  t.mock.restoreAll();
  t.mock.timers.reset();

  const plain = await mounted(t);
  plain.tap('quick1');
  plain.aim('left', 'a.kb', 700, 350);
  plain.frame();
  assert.deepEqual([plain.blocking, plain.args('intersect').length], [true, 0]);
  plain.unmount();
});

test('设置的收窄：清单的默认值和下拉的每个选项均可用', () => {
  const read = (over: Record<string, unknown> = {}) => readSettings(configOf('components/steamvr', over));
  assert.deepEqual(read(), {
    display: { options: { blockInput: true, grabDelay: 0.15, stretch: true, snap: true, recenter: 'away' }, limit: 8, quick: ['yanuo.shell-classic', null] },
    hit: { check: false, native: false }, everyFrame: true, native: true, follow: true, padPanel: 'yanuo.pad-input',
  });
  const each = <T>(key: string, pick: (s: ReturnType<typeof read>) => T): T[] => optionsOf('components/steamvr', key).map(value => pick(read({ [key]: value })));
  assert.deepEqual(each('grabDelay', s => s.display.options.grabDelay), [0, 0.15, 0.4]);
  assert.deepEqual(each('recenter', s => s.display.options.recenter), ['never', 'away', 'always']);
  assert.deepEqual(each('hitTest', s => s.hit.native), [false, true]);
  assert.deepEqual(each('textureSubmit', s => s.everyFrame), [true, false]);
  assert.deepEqual(each('attach', s => s.native), [true, false]);
  assert.deepEqual([read({ hitCheck: true }).hit.check, read({ followSpace: false }).follow, read({ padPanel: '' }).padPanel], [true, false, '']);
});

test('设置的值不合格时加载失败，指出是哪一项', () => {
  const load = (over: Record<string, unknown>) => (): void => mount({ config: { ...CONFIG, ...over } } as unknown as MainContext);
  assert.throws(load({ limit: null }), /setting "limit" is not a number: null/);
  assert.throws(load({ grabDelay: '0.2' }), /setting "grabDelay" is not one of 0, 0\.15, 0\.4: "0\.2"/);
  assert.throws(load({ followSpace: 'no' }), /setting "followSpace" is not .*: "no"/);
  assert.throws(load({ attach: 'JS' }), /setting "attach" is not one of native, js: "JS"/);
});

test('设置里纹理怎么交：textureSubmit 是 changed 时悬浮层仅在画面变化时提交', async t => {
  const rig = await mounted(t, r => {
    r.list = [KB];
    r.config = { ...CONFIG, textureSubmit: 'changed' };
  });
  rig.tap();
  rig.page('a.kb').send(1);
  rig.frame(22);
  const o = rig.panel('a.kb');
  const count = (): number => rig.args('setTexture').filter(a => a[0] === o.handle).length;
  assert.equal(count(), 2);                                        // 复制完一次、同一帧隔 30 毫秒复制完第二次
  rig.unmount();
  t.mock.restoreAll();
  t.mock.timers.reset();

  const plain = await mounted(t, r => { r.list = [KB]; });
  plain.tap();
  plain.page('a.kb').send(1);
  plain.frame(22);
  const kb = plain.panel('a.kb');
  assert.ok(plain.args('setTexture').filter(a => a[0] === kb.handle).length >= 19);
  plain.unmount();
});

test('设置变更(组件在同一进程内重新加载)：未存盘的布局立即保存；沿用保留的布局，面板无需再次按总开关键，位置不变', async t => {
  const rig = await mounted(t);
  rig.tap();
  rig.frame();
  const poses = [rig.panel('a.kb').pose, rig.panel('a.clock').pose];
  void rig.remote.set(WHO, 'a.clock', { meters: 0.5 });
  rig.frame();
  assert.equal(rig.writes.length, 0);                              // 防抖的 500 毫秒还没到
  rig.unmount();
  assert.deepEqual(rig.writes.map(w => w[0]), ['layout']);
  assert.equal((rig.writes[0]?.[1] as { panels: Record<string, { meters: number }> }).panels['a.clock']?.meters, 0.5);
  assert.ok(rig.carry.layout);

  rig.config = { ...CONFIG, blockInput: false };
  await rig.mount();
  assert.equal(rig.carry.layout, null);
  assert.deepEqual([rig.reads, rig.bench.acquired.length], [['layout'], 2]);   // 没有再读组件数据，重新取用
  rig.frame(3);
  assert.deepEqual([rig.panel('a.kb').pose, rig.panel('a.clock').pose], poses);
  assert.equal(rig.panel('a.clock').visible, true);
  near([rig.panel('a.clock').meters], [0.5], EPS);
  assert.deepEqual(rig.opened, ['a.kb frames', 'a.clock frames', 'a.kb frames', 'a.clock frames']);
  assert.deepEqual([rig.panels.stowed, rig.panels.options.blockInput, rig.views()], [false, false, ['a.kb true true', 'a.clock true true']]);
  rig.unmount();
});

// ---------- 远程服务 panels ----------

test('SteamVR 未连接时不打开面板页面；状态中列出全部面板且均未显示，布局仍可修改并立即发布', async t => {
  const rig = await mounted(t, r => { r.bench.backend.up = false; });
  rig.wait(PROBE * 3);
  assert.equal(rig.connects, 0);
  assert.deepEqual([rig.opened, rig.served], [[], ['panels']]);
  assert.deepEqual([rig.panels.connected, rig.panels.stowed, rig.views()], [false, true, ['a.kb true false', 'a.clock true false']]);
  void rig.remote.toggleAll(WHO);
  assert.deepEqual([rig.opened, rig.panels.stowed, rig.views()], [[], false, ['a.kb true false', 'a.clock true false']]);
  void rig.remote.open(WHO, 'a.clock', false);
  assert.deepEqual(rig.views(), ['a.kb true false', 'a.clock false false']);
  // SteamVR 启动后：连接时按布局显示
  rig.bench.backend.up = true;
  rig.wait(PROBE);
  rig.frame(3);
  assert.deepEqual([rig.connects, rig.opened], [1, ['a.kb frames']]);
  assert.equal(rig.panel().visible, true);
  assert.deepEqual([rig.panels.connected, rig.views()], [true, ['a.kb true true', 'a.clock false false']]);
  rig.unmount();
});

test('远程服务 panels：open、toggleAll、summon、reset、set、lockAll 作用于布局，悬浮层随后同步；忽略参数无效的调用', async t => {
  const rig = await mounted(t);
  void rig.remote.toggleAll(WHO);
  rig.frame(3);
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible], [true, true]);
  void rig.remote.open({ component: 'a.clock', where: 'panel' }, 'a.clock', false);
  rig.frame(2);
  assert.equal(rig.panel('a.clock').visible, false);
  assert.deepEqual([rig.panels.stowed, rig.views()], [false, ['a.kb true true', 'a.clock false false']]);
  void rig.remote.toggleAll(WHO);
  rig.frame(2);
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible, rig.panels.stowed], [true, true, false]);
  void rig.remote.toggleAll(WHO);
  rig.frame(2);
  assert.deepEqual([rig.panel('a.kb').visible, rig.panel('a.clock').visible, rig.panels.stowed], [false, false, true]);

  void rig.remote.toggleAll(WHO);
  void rig.remote.set(WHO, 'a.kb', { meters: 5, pinned: true });   // 宽度夹在清单的范围里
  void rig.remote.lockAll(WHO, true);
  rig.frame(2);
  near([rig.panel('a.kb').meters], [1.6], EPS);
  assert.deepEqual([rig.panels.locked, rig.panels.panels[0]?.pinned, rig.panels.panels[0]?.meters], [true, true, 1.6]);
  void rig.remote.toggleAll(WHO);                                  // 常显面板不收起
  rig.frame();
  assert.deepEqual(rig.views(), ['a.kb true true', 'a.clock true false']);
  rig.vr.setPose(0, at(1, 1.6, 0));
  void rig.remote.summon(WHO);                                     // 所有显示中的面板移至用户正前方
  rig.frame(2);
  near(rig.panel('a.kb').pose, arrange(at(1, 1.6, 0), 'low', []), EPS);
  void rig.remote.reset(WHO, 'a.kb');
  rig.frame(2);
  near([rig.panel('a.kb').meters], [0.8], EPS);

  const states = rig.published.length;
  void rig.remote.open(WHO, 'a.none', true);
  void rig.remote.open(WHO, 5, true);
  void rig.remote.open(WHO, 'a.kb', 'yes');
  void rig.remote.set(WHO, 'a.kb', { meters: 'wide' });
  void rig.remote.lockAll(WHO, 1);
  void rig.remote.reset(WHO, null);
  void rig.remote.summon(WHO, 7);
  rig.frame(2);
  assert.equal(rig.published.length, states);
  rig.unmount();
});

test('存盘：布局变化 500 毫秒后存入组件数据的 layout 键，其间再次变化则重新计时；仅保存全局锁和各面板的记录', async t => {
  const rig = await mounted(t);
  void rig.remote.lockAll(WHO, true);
  rig.frame();
  rig.wait(400);
  void rig.remote.set(WHO, 'a.kb', { pinned: true });
  rig.frame(3);
  rig.wait(470);
  assert.equal(rig.writes.length, 0);
  rig.wait(30);
  const [key, value] = rig.writes[0] ?? [];
  assert.equal(key, 'layout');
  const saved = value as { locked: boolean; panels: Record<string, { pinned: boolean; pose: number[] | null }> };
  assert.deepEqual([saved.locked, Object.keys(saved.panels), saved.panels['a.kb']?.pinned, saved.panels['a.clock']?.pose], [true, ['a.kb', 'a.clock'], true, null]);
  near(saved.panels['a.kb']?.pose ?? [], rig.panel('a.kb').pose, EPS);
  rig.unmount();
});

// ---------- 面板目录 ----------

test('面板目录变化：新加入目录的面板视为打开；面板所属组件关闭时关闭其页面并拆掉悬浮层，重新打开时恢复至关闭前的位置', async t => {
  const rig = await mounted(t, r => { r.list = [KB]; });
  rig.tap();
  assert.deepEqual(rig.views(), ['a.kb true true']);
  rig.catalog([KB, CLOCK]);
  rig.frame(3);
  assert.deepEqual([rig.opened, rig.panel('a.clock').visible, rig.views()], [['a.kb frames', 'a.clock frames'], true, ['a.kb true true', 'a.clock true true']]);
  const where = rig.panel('a.clock').pose;
  const clock = rig.page('a.clock');
  rig.catalog([KB]);
  rig.frame(2);
  assert.deepEqual([clock.closed, rig.overlay('a.clock'), rig.panel('a.kb').visible, rig.views()], [true, undefined, true, ['a.kb true true']]);
  rig.catalog([KB, info('a.third'), CLOCK]);
  rig.frame(4);
  assert.deepEqual(rig.views(), ['a.kb true true', 'a.third true true', 'a.clock true true']);
  assert.deepEqual(rig.panel('a.clock').pose, where);
  rig.unmount();
});

test('组件卸载完成(core/component-removed)：删除其面板记录，重新安装时按清单默认值初始化', async t => {
  const rig = await mounted(t);
  rig.tap();
  void rig.remote.set(WHO, 'a.clock', { meters: 0.5, pinned: true });
  rig.frame();
  rig.catalog([KB]);
  rig.bus('core/component-removed', 'a.clock');
  rig.bus('core/component-removed', 7);                            // 数据不是 id：忽略
  rig.frame();
  rig.wait(600);
  assert.deepEqual(Object.keys((rig.writes.at(-1)?.[1] as { panels: object }).panels), ['a.kb']);
  rig.catalog([KB, CLOCK]);
  rig.frame(2);
  assert.deepEqual(rig.panels.panels[1] && [rig.panels.panels[1].meters, rig.panels.panels[1].pinned], [0.3, false]);
  rig.unmount();
});

// ---------- 断开和重连 ----------

test('SteamVR 断开：页面保留、仅停止绘制，显示中的面板收起；重新连接后沿用同一页面，按总开关键恢复，指点事件送达原页面', async t => {
  const rig = await mounted(t, r => { r.list = [KB]; });
  rig.tap();
  const page = rig.page();
  rig.vr.emit(EVENT_QUIT);
  rig.frame();
  assert.deepEqual([page.painting, page.closed], [false, false]);
  assert.deepEqual([rig.panels.connected, rig.panels.stowed, rig.views()], [false, true, ['a.kb true false']]);
  assert.deepEqual(rig.status.at(-1), { led: 'idle', label: 'STEAMVR' });
  rig.wait(PROBE);
  rig.frame(2);
  assert.deepEqual([rig.connects, rig.overlay('a.kb'), page.painting], [2, undefined, false]);
  assert.deepEqual([rig.panels.connected, rig.views()], [true, ['a.kb true false']]);
  rig.tap();
  assert.deepEqual([rig.panel().visible, rig.opened, page.painting], [true, ['a.kb frames'], true]);
  rig.aim('right', 'a.kb', 700, 350);
  assert.deepEqual(page.inputs.at(-1), { kind: 'move', x: 700, y: 350, held: false });
  rig.unmount();
});

test('无可显示的面板：照样连着，总开关键不起作用；此后加入目录的面板按一次总开关键即显示', async t => {
  const rig = await mounted(t, r => { r.list = []; });
  assert.equal(rig.connects, 1);
  rig.tap();
  rig.tap();
  assert.deepEqual([rig.opened, rig.vr.overlays.map(o => o.key), rig.views()], [[], [DOT.left, DOT.right], []]);
  rig.catalog([CLOCK]);
  rig.frame();
  assert.deepEqual([rig.opened, rig.views()], [[], ['a.clock true false']]);
  rig.tap();
  assert.deepEqual([rig.panel('a.clock').visible, rig.views()], [true, ['a.clock true true']]);
  rig.unmount();
});

// ---------- 生效和等着 ----------

test('处于待命的显示方(其他显示方优先)：不取用运行时、不打开面板页面，状态栏显示未连接；生效后才取用并按布局显示', async t => {
  const rig = await mounted(t, r => { r.active = false; });
  rig.wait(PROBE * 4);
  assert.deepEqual([rig.served, rig.bench.acquired, rig.connects, rig.opened], [['panels'], [], 0, []]);
  assert.deepEqual(rig.status, [{ led: 'idle', label: 'STEAMVR' }]);
  assert.deepEqual([rig.panels.connected, rig.views()], [false, ['a.kb true false', 'a.clock true false']]);
  assert.deepEqual(rig.logs, []);
  rig.activate(true);
  rig.frame();
  assert.deepEqual([rig.connects, rig.panels.connected, rig.status.at(-1)], [1, true, { led: 'ok', label: 'STEAMVR', value: '0' }]);
  rig.tap();
  assert.deepEqual([rig.opened, rig.views()], [['a.kb frames', 'a.clock frames'], ['a.kb true true', 'a.clock true true']]);
  rig.unmount();
});

test('生效的显示方转为待命：放掉运行时，拿掉悬浮层，关闭全部面板页面(为按下的扳机补发抬起)；再次生效时重新取用，按总开关键恢复', async t => {
  const rig = await mounted(t);
  rig.tap();
  const pages = [...rig.pages];
  rig.aim('right', 'a.kb', 700, 350);
  rig.press('click', 'right', true);
  rig.frame();
  rig.activate(false);
  assert.deepEqual([rig.bench.handles.at(-1)?.released, rig.bench.runtime.users, pages.map(p => p.closed)], [true, [], [true, true]]);
  assert.deepEqual(pages[0]?.events.slice(-2), ['up 700,350', 'leave']);
  assert.deepEqual([rig.panels.connected, rig.views(), rig.status.at(-1)], [false, ['a.kb true false', 'a.clock true false'], { led: 'idle', label: 'STEAMVR' }]);
  rig.frame(3);
  assert.equal(rig.opened.length, 2);
  pages[0]?.report('gone', 'taken over');
  assert.deepEqual(rig.views(), ['a.kb true false', 'a.clock true false']);
  rig.activate(true);
  rig.frame(3);
  assert.deepEqual([rig.bench.acquired.length, rig.panels.connected, rig.panels.stowed, rig.opened.length], [2, true, true, 3]);
  rig.tap();
  assert.deepEqual([rig.opened.slice(2), rig.views()], [['a.kb frames', 'a.clock frames'], ['a.kb true true', 'a.clock true true']]);
  rig.unmount();
});

// ---------- 附着的面板、跟着游玩空间 ----------

test('设置里附着的面板怎么跟着设备：attach 是 native 时由运行时贴在设备上，是 js 时每帧设绝对位置', async t => {
  const stored = { locked: false, panels: { 'a.hud': { open: true, pinned: true, locked: false, meters: null, anchor: 'head', glance: false, pose: at(0, -0.2, -0.6) } } };
  const rig = await mounted(t, r => {
    r.list = [HUD];
    r.stored = stored;
  });
  rig.frame(3);
  assert.equal(rig.panel('a.hud').device, 0);
  near(rig.panel('a.hud').pose, at(0, -0.2, -0.6), EPS);
  assert.deepEqual([rig.panels.panels[0]?.anchor, rig.panels.panels[0]?.visible], ['head', true]);
  rig.unmount();
  t.mock.restoreAll();
  t.mock.timers.reset();

  const plain = await mounted(t, r => {
    r.list = [HUD];
    r.stored = stored;
    r.config = { ...CONFIG, attach: 'js' };
  });
  plain.frame(3);
  assert.deepEqual([plain.args('placeOn').length, plain.panel('a.hud').device], [0, null]);
  near(plain.panel('a.hud').pose, at(0, 1.4, -0.6), EPS);
  plain.unmount();
});

test('面板是否跟随游玩空间的设置：跟随时取用锚定空间，不跟随时取用站立空间', async t => {
  const rig = await mounted(t);
  assert.deepEqual(rig.bench.acquired, [{ spaces: ['anchored'] }]);
  rig.unmount();
  t.mock.restoreAll();
  t.mock.timers.reset();

  const off = await mounted(t, r => { r.config = { ...CONFIG, followSpace: false }; });
  assert.deepEqual(off.bench.acquired, [{ spaces: ['standing'] }]);
  off.tap();
  assert.ok(off.args('place').every(a => a[1] === 'standing'));
  off.unmount();
});
