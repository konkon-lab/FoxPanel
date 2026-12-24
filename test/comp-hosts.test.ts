import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { electron, resetElectron, type FakeProcess } from './comp-helpers.ts';
import { appInfo } from './component-context.ts';
import { MALFORMED } from '../src/main/components/host.ts';
import { ComponentHosts, type HostsComponent } from '../src/main/components/hosts.ts';
import type { LeaveReason, PartHost } from '../src/main/components/part.ts';
import { ComponentStorage } from '../src/main/components/storage.ts';
import { Diagnostics } from '../src/main/diagnostics.ts';
import { ComponentStates } from '../src/main/states.ts';
import { StatusItems } from '../src/main/status.ts';
import { micHostPart } from '../src/main/virtual-mic/port.ts';
import type { AppRequest, FromProcess, PanelRequest, Received, RelayRequest, ToProcess } from '../src/shared/host-protocol.ts';
import type { Log } from '../src/main/logs.ts';
import type { AppInfo, PanelInfo, VirtualMicState } from '../src/shared/public/main.ts';
import type { XrRequest, XrWants } from '../src/shared/xr-thread.ts';

// 一个主进程组件；own 为真时独占一个进程，指定 group 时运行于同名进程
const comp = (id: string, own = false, group = own ? id : ''): HostsComponent => ({ id, file: `${id}.js`, mtime: 0, requires: {}, config: {}, exposed: {}, group });
const say = (p: FakeProcess | undefined, m: FromProcess): void => void p?.emit('message', m);
const XR_WANTS: XrWants = { spaces: ['standing'], frames: true, eyes: false };   // 组件取用 VR 运行时时进程发来的选项
const kinds = (p: FakeProcess | undefined): unknown[] => (p?.sent ?? []).map(m => (m as { t: string }).t);

// 进程启动时收到的各种消息，依次为各项状态和 load；其中的 load，和此后收到的消息
const STARTED = ['info', 'pnList', 'vmState', 'logs', 'load'];
const loadOf = (p: FakeProcess | undefined): { components: Record<string, unknown>[] } => p?.sent[STARTED.length - 1] as { components: Record<string, unknown>[] };
const since = (p: FakeProcess | undefined): unknown[] => (p?.sent ?? []).slice(STARTED.length);

interface Rig {
  hosts: ComponentHosts;
  info(next: AppInfo): void;      // 更换 deps.info 的返回值
  changed(): number;              // deps.changed 被调了几次
  gone: PartHost[];               // 开始停止或已意外退出的进程(hostGone)
  exited: PartHost[];             // 已退出的进程(hostExited)
  bus: [string, unknown][];       // 转给页面的总线消息
  states: [string, unknown][];    // 发给页面的组件状态
  left: [string, LeaveReason][];  // 不再由所在的进程运行的组件和原因(componentLeft)
  plans: string[][];              // 全部进程要运行的组件 id(planned)
  trail: string[];                // planned、componentLeft 两种通知的先后
  // 各部分收到的消息和发它的进程
  relay: [Received, PartHost][];      // 远程服务
  requests: [Received, PartHost][];   // 应用信息和通用请求
  panels: [Received, PartHost][];     // 面板页面和画布页面
  xr: [Received, PartHost][];         // VR 运行时
  status: StatusItems;                // 状态栏项
  logged: string[];              // 运行日志里的行：「级别 来源 内容」
  mic: unknown[][];              // 交给核心的虚拟麦克风调用：[方法, 组件, 参数…]
  world: { state: VirtualMicState; accept: boolean };   // 当时的虚拟麦克风状态、核心的 begin 的返回值
}

// 虚拟麦克风的状态：一支麦克风，capturing 为真时有程序在录
const mics = (capturing: boolean): VirtualMicState => ({ mics: [{ index: 0, name: 'Test Mic', ready: true, capturing }] });
const MICS = mics(false);

// 进程启动时带给它的应用信息
const INFO = appInfo({ locale: 'ja' });

// 进程启动时带给它的面板目录
const CLOCK: PanelInfo = {
  id: 'a.clock', name: 'Clock', width: 480, height: 200, scale: 1, fps: 30, meters: 0.5, minMeters: 0.1, maxMeters: 2,
  anchor: 'world', spawn: 'front', glance: false, keep: false, pieces: [],
};
const PANELS: PanelInfo[] = [CLOCK];

function rig(t: TestContext): Rig {
  resetElectron();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-hosts-'));
  let changed = 0;
  let info = INFO;
  const gone: PartHost[] = [];
  const exited: PartHost[] = [];
  const bus: [string, unknown][] = [];
  const states: Rig['states'] = [];
  const left: Rig['left'] = [];
  const plans: string[][] = [];
  const trail: string[] = [];
  const relay: Rig['relay'] = [];
  const requests: Rig['requests'] = [];
  const panels: Rig['panels'] = [];
  const xr: Rig['xr'] = [];
  const status = new StatusItems();
  const logged: string[] = [];
  const mic: unknown[][] = [];
  const world = { state: MICS, accept: true };
  const diagnostics = new Diagnostics(path.join(dir, 'diagnostics.json'), INFO.version, text => assert.fail(text), () => Date.now());
  const log: Log = (text, level = 'info', source = '') => void logged.push(`${level} ${source} ${text}`);
  const hosts = new ComponentHosts({
    fork: (file, { name, env }) => electron.fork(file, [], { serviceName: name, env }),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    now: () => Date.now(),
    diagnostics,
    file: 'component-host.js', shared: {}, dataDir: dir, appDir: dir, storage: new ComponentStorage(dir, log),
    log,
    opening: () => [{ t: 'info', info }, { t: 'pnList', panels: PANELS }, { t: 'vmState', state: world.state }, { t: 'logs', lines: [] }],
    bus: (channel, data) => bus.push([channel, data]), changed: () => { changed++; },
    info: () => info,
    parts: {
      app: { message: (m, h) => void requests.push([m, h]) },
      relay: {
        message: (m, h) => void relay.push([m, h]),
        planned: ids => {
          plans.push([...ids]);
          trail.push('planned');
        },
        componentLeft: (id, why) => {
          left.push([id, why]);
          trail.push(`left ${id}`);
        },
        hostGone: h => void gone.push(h),
      },
      pages: { message: (m, h) => void panels.push([m, h]) },
      xr: { message: (m, h) => void xr.push([m, h]), hostExited: h => void exited.push(h) },
      diagnostics,
      state: new ComponentStates({ send: (id, value) => void states.push([id, value]), log, now: () => Date.now() }),
      status,
      virtualMic: micHostPart({
        begin: (component, clip, n) => {
          mic.push(['begin', component, clip, n]);
          return world.accept;
        },
        audio: (component, clip, pcm) => void mic.push(['audio', component, clip, pcm]),
        end: (component, clip) => void mic.push(['end', component, clip]),
        cancel: (component, clip) => void mic.push(['cancel', component, clip]),
        forget: component => void mic.push(['forget', component]),
      }),
    },
  });
  t.after(() => {
    void hosts.stop();
    for (const p of electron.forked) p.emit('exit', 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { hosts, info: next => { info = next; }, changed: () => changed, gone, exited, bus, states, left, plans, trail, relay, requests, panels, xr, status, logged, mic, world };
}

// 状态栏项
const OK = { led: 'ok', label: 'ok' } as const;
const LATE = { led: 'wait', label: 'late' } as const;

test('分进程：共用进程和 process: own 的各一个，写了同一个进程名的在同一个进程里；计划中不存在的独立进程予以停止并发出通知，其上报的状态栏项不再计入', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  assert.deepEqual(electron.forked.map(p => p.name), ['FoxPanel 组件', 'FoxPanel a.own']);
  assert.deepEqual([kinds(shared), kinds(own)], [STARTED, STARTED]);
  assert.equal(r.hosts.status, 'running');
  say(own, { t: 'status', component: 'a.own', item: OK });
  assert.deepEqual([...r.status.items], [['a.own', OK]]);

  const before = r.changed();
  r.hosts.load([comp('a.x')]);
  // 先令进程卸载组件，卸载完成后结束进程
  assert.deepEqual([kinds(own).at(-1), own?.killed], ['stop', false]);
  say(own, { t: 'stopped' });
  assert.equal(own?.killed, true);
  assert.equal(shared?.killed, false);
  assert.equal(r.changed(), before + 1);
  assert.deepEqual([r.gone.length, r.exited.length], [1, 0]);
  assert.deepEqual([...r.status.items], []);
  // 被停止的进程退出：不视为崩溃，不重启；这时才通知进程已退出
  own?.emit('exit', 0);
  assert.deepEqual([electron.forked.length, r.hosts.status, r.gone.length, r.exited.length], [2, 'running', 1, 1]);
  // 计划没变：不通知
  r.hosts.load([comp('a.x')]);
  assert.equal(r.changed(), before + 1);
  // 写了同一个进程名的两个组件在同一个进程里，交给进程的条目里没有 group
  r.hosts.load([comp('a.x'), comp('a.one', false, 'voice'), comp('a.two', false, 'voice')]);
  assert.equal(electron.forked.length, 3);
  assert.deepEqual(loadOf(electron.forked[2]).components.map(c => [c['id'], 'group' in c]), [['a.one', false], ['a.two', false]]);
  assert.equal(r.changed(), before + 1);
});

test('停止进程：等待组件卸载期间处理其组件数据和日志，总线消息和状态栏项不处理；组件已卸载的数据不写入；超过 5 秒时结束进程', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t);
  const info: AppInfo = { ...INFO, components: [{ id: 'a.own' } as AppInfo['components'][number]] };
  r.info(info);
  r.hosts.load([comp('a.own', true), comp('a.gone', false, 'a.own')]);
  const own = electron.forked.at(-1);
  say(own, { t: 'status', component: 'a.own', item: OK });
  assert.deepEqual([...r.status.items], [['a.own', OK]]);
  r.hosts.load([]);
  assert.deepEqual([...r.status.items], []);
  say(own, { t: 'storage', component: 'a.own', req: 1, call: { op: 'set', key: 'k', value: 2 } });
  say(own, { t: 'storage', component: 'a.gone', req: 2, call: { op: 'set', key: 'k', value: 2 } });
  assert.deepEqual(own?.sent.slice(-2), [{ t: 'reply', req: 1, value: null }, { t: 'reply', req: 2, value: null, error: '组件已卸载' }]);
  say(own, { t: 'log', component: 'a.own', text: 'saved', level: 'info' });
  say(own, { t: 'bus', channel: 'a.own/x', data: 1 });
  say(own, { t: 'status', component: 'a.own', item: LATE });
  assert.deepEqual([r.logged, r.bus, [...r.status.items]], [['info a.own saved'], [], []]);
  t.mock.timers.tick(4999);
  assert.equal(own?.killed, false);
  t.mock.timers.tick(1);
  assert.equal(own?.killed, true);
  assert.match(r.logged.at(-1) ?? '', /^warn {2}component host did not unload in 5s/);
});

test('停止期间再次启用组件：旧进程退出后才启动新进程，只启动一个；全部停止后不再启动', async t => {
  const r = rig(t);
  r.hosts.load([comp('a.own', true)]);
  const first = electron.forked.at(-1);
  const count = electron.forked.length;
  r.hosts.load([]);
  r.hosts.load([comp('a.own', true)]);
  r.hosts.load([{ ...comp('a.own', true), mtime: 1 }]);
  assert.deepEqual([electron.forked.length, r.hosts.status], [count, 'running']);
  first?.emit('exit', 0);
  await new Promise(resolve => { setImmediate(resolve); });
  assert.equal(electron.forked.length, count + 1);
  const second = electron.forked.at(-1);
  assert.deepEqual(loadOf(second).components.map(c => c['mtime']), [1]);

  r.hosts.load([]);
  r.hosts.load([comp('a.own', true)]);
  let done = false;
  const ending = r.hosts.stop().then(() => { done = true; });
  await new Promise(resolve => { setImmediate(resolve); });
  assert.equal(done, false);
  for (const p of electron.forked) p.emit('exit', 0);
  await ending;
  assert.equal(electron.forked.length, count + 1);
});

test('诊断订阅仅能代表本进程的组件，独立进程重启后可收到自身的意外退出', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { hosts } = rig(t);
  hosts.load([comp('t.source'), comp('t.reader', true)]);
  const [shared, first] = electron.forked;
  const watch = { t: 'diagnostics', component: 't.reader', action: 'watch', token: 1 } as const;
  say(first, watch);
  say(shared, watch);
  say(shared, { t: 'loaded', component: 't.source', error: 'private' });
  assert.equal(kinds(shared).includes('diagnostic'), false);
  assert.equal(kinds(first).at(-1), 'diagnostic');
  const last = first?.sent.at(-1) as { event: { id: string; type: string } };
  assert.equal(last.event.type, 'load-failed');
  assert.doesNotMatch(JSON.stringify(last), /private/);
  say(first, { ...watch, action: 'ack', event: last.event.id });
  first?.emit('exit', 1);
  t.mock.timers.tick(1000);
  const second = electron.forked[2];
  say(second, watch);
  const crash = second?.sent.at(-1) as { event: { type: string; component: string } };
  assert.equal(crash.event.component, 't.reader');
  assert.equal(crash.event.type, 'crash');
  say(first, { ...watch, action: 'reset' });
  hosts.load([comp('t.source')]);
  hosts.load([comp('t.source'), comp('t.reader', true)]);
  second?.emit('exit', 0);
  await new Promise(resolve => { setImmediate(resolve); });
  say(electron.forked[3], watch);
  assert.deepEqual(kinds(electron.forked[3]), STARTED);
});

test('崩溃：清除进程上报的状态栏项，1 秒后重启；1 分钟内第 3 次崩溃时停止，等待手动重启', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const r = rig(t);
  r.hosts.load([comp('a.x')]);
  const first = electron.forked[0];
  say(first, { t: 'status', component: 'a.x', item: OK });
  assert.deepEqual([...r.status.items], [['a.x', OK]]);
  say(first, { t: 'loaded', component: 'a.x', error: 'boom' });
  assert.equal(r.hosts.errors.get('a.x'), 'boom');
  assert.deepEqual(r.logged, ['error a.x load failed: boom']);
  first?.emit('exit', 1);
  assert.deepEqual([r.hosts.status, [...r.status.items], r.gone.length, r.exited.length], ['restarting', [], 1, 1]);
  assert.equal(r.hosts.errors.get('a.x'), 'boom');
  t.mock.timers.tick(999);
  assert.equal(electron.forked.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual([electron.forked.length, r.hosts.status], [2, 'running']);
  electron.forked[1]?.emit('exit', 1);
  t.mock.timers.tick(1000);
  assert.equal(electron.forked.length, 3);
  electron.forked[2]?.emit('exit', 1);
  assert.equal(r.hosts.status, 'crashed');
  assert.equal(r.logged.at(-1), 'error  component host exited 3 times in 60 s, not restarting');
  t.mock.timers.tick(60_000);
  assert.equal(electron.forked.length, 3);
  // 再次加载相同计划：已停止的进程不自动启动
  r.hosts.load([comp('a.x')]);
  assert.equal(electron.forked.length, 3);
  r.hosts.restart();
  assert.deepEqual([electron.forked.length, r.hosts.status, r.hosts.errors.size], [4, 'running', 0]);
});

test('等待重启时再次加载相同计划：不提前启动，退出次数不清零；没有组件的进程不通知状态变化', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const r = rig(t);
  const same = [comp('a.own', true)];
  r.hosts.load(same);
  const changed = r.changed();
  r.hosts.load(same);
  assert.equal(r.changed(), changed);
  for (const n of [1, 2]) {
    electron.forked[n - 1]?.emit('exit', 1);
    r.hosts.load(same);
    t.mock.timers.tick(999);
    assert.deepEqual([electron.forked.length, r.hosts.status], [n, 'restarting']);
    t.mock.timers.tick(1);
    assert.deepEqual([electron.forked.length, r.hosts.status], [n + 1, 'running']);
  }
  electron.forked[2]?.emit('exit', 1);
  assert.equal(r.hosts.status, 'crashed');
});

test('连续崩溃停下后手动重启、组件列表有变化：均重新计退出次数', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const r = rig(t);
  // 连续退出到停下，返回期间启动过的进程数
  const crash = (): number => {
    const from = electron.forked.length;
    while (r.hosts.status !== 'crashed') {
      electron.forked.at(-1)?.emit('exit', 1);
      t.mock.timers.tick(1000);
    }
    return electron.forked.length - from + 1;
  };
  r.hosts.load([comp('a.x')]);
  assert.equal(crash(), 3);
  r.hosts.restart();
  assert.equal(r.hosts.status, 'running');
  assert.equal(crash(), 3);
  r.hosts.load([comp('a.x'), comp('a.y')]);
  assert.equal(r.hosts.status, 'running');
  assert.equal(crash(), 3);
});

test('组件数据的请求：结果和错误都回 reply', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x')]);
  const p = electron.forked[0];
  say(p, { t: 'storage', component: 'a.x', req: 1, call: { op: 'set', key: 'k', value: 1 } });
  say(p, { t: 'storage', component: 'a.x', req: 2, call: { op: 'get', key: 'k' } });
  // 组件进程发来的操作不认识
  p?.emit('message', { t: 'storage', component: 'a.x', req: 3, call: { op: 'clear', key: 'k' } });
  say(p, { t: 'storage', component: '../x', req: 4, call: { op: 'get', key: 'k' } });
  assert.deepEqual(since(p), [
    { t: 'reply', req: 1, value: null },
    { t: 'reply', req: 2, value: 1 },
    { t: 'reply', req: 3, value: null, error: '操作无效' },
    { t: 'reply', req: 4, value: null, error: '组件 id 无效' },
  ]);
});

test('一个进程发的总线消息转给别的进程和页面，不发回它自己', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  say(shared, { t: 'bus', channel: 'c', data: 1 });
  assert.deepEqual(own?.sent.at(-1), { t: 'bus', channel: 'c', data: 1 });
  assert.ok(!kinds(shared).includes('bus'));
  assert.deepEqual(r.bus, [['c', 1]]);
});

test('组件的状态：只收进程正在运行的组件发的，按收到的先后发给页面；组件移出列表、进程退出时清空，之后迟到的不收', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.y'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  say(shared, { t: 'state', component: 'a.x', value: { n: 1 } });
  say(shared, { t: 'bus', channel: 'a.x/c', data: 1 });
  say(shared, { t: 'state', component: 'a.own', value: 'not here' });
  say(own, { t: 'state', component: 'a.own', value: 2 });
  // 重载期间：卸载完发清空，加载后发新的
  say(shared, { t: 'state', component: 'a.x', value: null });
  say(shared, { t: 'state', component: 'a.x', value: { n: 2 } });
  say(shared, { t: 'state', component: 'a.y', value: 3 });
  assert.deepEqual(r.states, [['a.x', { n: 1 }], ['a.own', 2], ['a.x', null], ['a.x', { n: 2 }], ['a.y', 3]]);
  assert.deepEqual(r.bus, [['a.x/c', 1]]);

  r.states.length = 0;
  r.hosts.load([comp('a.y'), comp('a.own', true)]);
  assert.deepEqual(r.states, [['a.x', null]]);
  say(shared, { t: 'state', component: 'a.x', value: { n: 3 } });
  say(shared, { t: 'state', component: 'a.x', value: null });
  assert.deepEqual(r.states, [['a.x', null]]);

  r.states.length = 0;
  own?.emit('exit', 1);
  assert.deepEqual(r.states, [['a.own', null]]);
  r.states.length = 0;
  void r.hosts.stop();
  assert.deepEqual(r.states, [['a.y', null]]);
});

test('组件不再由进程运行时通知各部分，各一次：移出列表的、改到别的进程的，进程停止或意外退出时其全部组件；留在进程里的不计入，条目有变化的通知为重新加载', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.y'), comp('a.z'), comp('a.own', true)]);
  const [, own] = electron.forked;
  // a.own 改到共用进程：独立进程停止
  r.hosts.load([comp('a.x'), comp('a.y'), comp('a.z'), comp('a.own')]);
  assert.deepEqual([kinds(own).at(-1), r.left], ['stop', [['a.own', 'removed']]]);
  // a.y 改到独立进程：共用进程不重启，只有它计入
  r.left.length = 0;
  r.hosts.load([comp('a.x'), comp('a.y', true), comp('a.z'), comp('a.own')]);
  assert.deepEqual(r.left, [['a.y', 'removed']]);
  // a.x 的条目有变化：进程将重新加载它
  r.left.length = 0;
  r.hosts.load([{ ...comp('a.x'), mtime: 1 }, comp('a.y', true), comp('a.z'), comp('a.own')]);
  assert.deepEqual(r.left, [['a.x', 'reloading']]);
  // 共用进程的组件全部移出：进程停止，运行中的组件全部计入
  r.left.length = 0;
  r.hosts.load([comp('a.y', true)]);
  assert.deepEqual(r.left, [['a.x', 'removed'], ['a.z', 'removed'], ['a.own', 'removed']]);
  // 进程意外退出
  r.left.length = 0;
  electron.forked[2]?.emit('exit', 1);
  assert.deepEqual(r.left, [['a.y', 'removed']]);
});

test('要运行的组件有变化时，各部分先得到全部进程的组件 id，再收到组件不再运行的通知', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  r.hosts.load([comp('a.x')]);
  assert.deepEqual(r.plans, [['a.x', 'a.own'], ['a.x']]);
  assert.deepEqual(r.trail, ['planned', 'planned', 'left a.own']);
});

test('进程启动时先依次发送各项状态当时的一份，再发送 load；重启时重新取当时的状态', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  const opening = (state: VirtualMicState): ToProcess[] => [{ t: 'info', info: INFO }, { t: 'pnList', panels: PANELS }, { t: 'vmState', state }, { t: 'logs', lines: [] }];
  for (const p of [shared, own]) {
    assert.deepEqual(p?.sent.slice(0, -1), opening(MICS));
    assert.deepEqual(Object.keys(loadOf(p)).sort(), ['appDir', 'components', 'dataDir', 'run', 'shared', 't']);
  }
  own?.emit('exit', 1);
  const on = mics(true);
  r.world.state = on;
  t.mock.timers.tick(1000);
  const again = electron.forked[2];
  assert.deepEqual([kinds(again), again?.sent.slice(0, -1)], [STARTED, opening(on)]);
});

test('发给全部进程的消息：运行中的进程各收到一份，等待重启的进程不接收', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  const info: ToProcess = { t: 'info', info: { ...INFO, locale: 'en', packaged: true } };
  r.hosts.broadcast(info);
  assert.deepEqual([shared?.sent.at(-1), own?.sent.at(-1)], [info, info]);
  own?.emit('exit', 1);
  const kept = own?.sent.length;
  const list: ToProcess = { t: 'pnList', panels: [CLOCK, { ...CLOCK, id: 'a.notes' }] };
  r.hosts.broadcast(list);
  assert.deepEqual([shared?.sent.at(-1), own?.sent.length], [list, kept]);
});

test('面板页面的消息：原样转交宿主的面板页面部分，并附带发送方进程', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  const asked: PanelRequest[] = [
    { t: 'pnOpen', component: 'a.own', id: 'a.clock', mode: 'frames' },
    { t: 'pnRelease', component: 'a.own', id: 'a.clock', seq: 3 },
    { t: 'pnInput', component: 'a.own', id: 'a.clock', event: { kind: 'move', x: 1, y: 2, held: false } },
    { t: 'pnPaint', component: 'a.own', id: 'a.clock', on: false },
    { t: 'pnFps', component: 'a.own', id: 'a.clock', fps: 15 },
    { t: 'pnClose', component: 'a.own', id: 'a.clock', linger: true },
    // 仅用于画布页面的三条
    { t: 'pnCanvas', component: 'a.own', entry: 'canvas.js', width: 640, height: 360, scale: 1, fps: 30 },
    { t: 'pnResize', component: 'a.own', id: 'a.own/canvas.js', width: 800, height: 450 },
    { t: 'pnRepaint', component: 'a.own', id: 'a.own/canvas.js', request: 1 },
  ];
  for (const m of asked) say(own, m);
  say(shared, { t: 'pnOpen', component: 'a.x', id: 'a.clock', mode: 'window' });
  assert.deepEqual(r.panels.map(([m]) => m), [...asked, { t: 'pnOpen', component: 'a.x', id: 'a.clock', mode: 'window' }]);
  const [ownHost, sharedHost] = [r.panels[0]?.[1], r.panels.at(-1)?.[1]];
  assert.ok(ownHost && sharedHost && ownHost !== sharedHost);
  assert.ok(r.panels.slice(0, -1).every(([, h]) => h === ownHost));
  assert.deepEqual([ownHost.runs('a.own'), sharedHost.runs('a.own')], [true, false]);
  // 别的消息没有被当成面板页面的
  assert.deepEqual([r.relay.length, r.requests.length], [0, 0]);
});

test('远程服务的消息和通用请求：原样转交宿主对应的部分，并附带发送方进程；进程能够识别自身加载的组件', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.y'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  const relayed: RelayRequest[] = [
    { t: 'rvServe', component: 'a.own', name: 'keyboard' },
    { t: 'rvState', component: 'a.own', name: 'keyboard', state: { text: '' } },
    { t: 'rvResult', req: 3, value: 1 },
    { t: 'rvClose', component: 'a.own', name: 'keyboard' },
  ];
  for (const m of relayed) say(own, m);
  const used: RelayRequest[] = [
    { t: 'rvUse', name: 'keyboard', on: true },
    { t: 'rvEvery', name: 'output', on: true },
    { t: 'rvCall', component: 'a.x', name: 'keyboard', method: 'act', args: [1] },
    { t: 'rvCall', component: 'a.x', name: 'output', to: 'a.own', method: 'send', args: [1] },
    { t: 'rvCall', component: 'a.x', req: 4, name: 'output', to: 'a.own', method: 'send', args: [1], wait: 45_000 },
  ];
  for (const m of used) say(shared, m);
  assert.deepEqual(r.relay.map(([m]) => m), [...relayed, ...used]);
  const [ownHost, sharedHost] = [r.relay[0]?.[1], r.relay[4]?.[1]];
  assert.ok(ownHost && sharedHost && ownHost !== sharedHost);
  assert.deepEqual(r.relay.map(([, h]) => h === ownHost), [true, true, true, true, false, false, false, false, false]);
  assert.deepEqual([ownHost.runs('a.own'), ownHost.runs('a.x'), sharedHost.runs('a.x'), sharedHost.runs('a.y'), sharedHost.runs('a.own'), sharedHost.runs('a.none')], [true, false, true, true, false, false]);
  // 通用请求
  const asked: AppRequest[] = [{ t: 'setOn', component: 'a.y', id: 'a.x', on: false }, { t: 'clipRead', req: 3 }, { t: 'clipWrite', text: 'copied' }];
  for (const m of asked) say(shared, m);
  assert.deepEqual(r.requests.map(([m]) => m), asked);
  assert.ok(r.requests.every(([, h]) => h === sharedHost));
  // 回复和远程调用返回至发起方进程
  sharedHost.reply(1, ['a.out']);
  ownHost.post({ t: 'rvInvoke', name: 'keyboard', component: 'a.own', method: 'act', args: [1], caller: { component: 'a.x', where: 'process' } });
  assert.deepEqual(shared?.sent.at(-1), { t: 'reply', req: 1, value: ['a.out'] });
  assert.deepEqual((own?.sent.at(-1) as { t: string }).t, 'rvInvoke');
  // 组件列表变化：进程识别的组件随之更新
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  assert.deepEqual([sharedHost.runs('a.x'), sharedHost.runs('a.y')], [true, false]);
});

test('VR 运行时：取用和放掉原样转交宿主并附带发送方进程；组件进程的线程池调大到 8 条', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  assert.deepEqual(electron.forked.map(p => p.env?.['UV_THREADPOOL_SIZE']), ['8', '8']);
  const asked: XrRequest[] = [{ t: 'xrAcquire', component: 'a.own', lease: 1, options: { ...XR_WANTS, spaces: ['raw'] } }, { t: 'xrRelease', component: 'a.own', lease: 1 }];
  for (const m of asked) say(own, m);
  say(shared, { t: 'xrAcquire', component: 'a.x', lease: 1, options: XR_WANTS });
  assert.deepEqual(r.xr.map(([m]) => m), [...asked, { t: 'xrAcquire', component: 'a.x', lease: 1, options: XR_WANTS }]);
  const [ownHost, sharedHost] = [r.xr[0]?.[1], r.xr[2]?.[1]];
  assert.ok(ownHost && sharedHost && ownHost !== sharedHost && r.xr[1]?.[1] === ownHost);
  assert.deepEqual([r.relay.length, r.requests.length, r.panels.length], [0, 0, 0]);
});

test('VR 运行时的取用保留到进程退出：停止进程时不通知已退出，其组件卸载时发来的放掉仍转交、取用不转交；卸载完成、进程退出时通知一次，退出后迟到的放掉不转交；超时被结束的进程同样在退出时通知', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t);
  r.hosts.load([comp('a.own', true), comp('a.slow', true)]);
  const [own, slow] = electron.forked;
  say(own, { t: 'xrAcquire', component: 'a.own', lease: 1, options: XR_WANTS });
  const ownHost = r.xr[0]?.[1];
  r.xr.length = 0;
  // 两个独立进程的组件停用：进程开始停止，远程服务和面板页面即刻失效，取用保留
  r.hosts.load([]);
  assert.deepEqual([kinds(own).at(-1), kinds(slow).at(-1), r.gone.length, r.exited.length], ['stop', 'stop', 2, 0]);
  say(own, { t: 'xrAcquire', component: 'a.own', lease: 2, options: XR_WANTS });
  say(own, { t: 'xrRelease', component: 'a.own', lease: 1 });
  assert.deepEqual(r.xr, [[{ t: 'xrRelease', component: 'a.own', lease: 1 }, ownHost]]);
  say(own, { t: 'stopped' });
  assert.deepEqual([own?.killed, r.exited.length], [true, 0]);
  own?.emit('exit', 0);
  assert.deepEqual(r.exited, [ownHost]);
  say(own, { t: 'xrRelease', component: 'a.own', lease: 1 });
  assert.equal(r.xr.length, 1);
  // 另一个进程未在 5 秒内卸载完：被结束，退出时通知
  t.mock.timers.tick(5000);
  assert.deepEqual([slow?.killed, r.exited.length], [true, 1]);
  slow?.emit('exit', 1);
  assert.equal(r.exited.length, 2);
  assert.notEqual(r.exited[1], ownHost);
});

// ---- 虚拟麦克风 ----

test('虚拟麦克风调用：发送方进程加载着该组件时才交给核心，参数原样交出；vmBegin 回复核心给出的结果，不在该进程里的组件回复 false', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.y'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  say(shared, { t: 'vmBegin', component: 'a.x', req: 1, clip: 1, mic: 0 });
  r.world.accept = false;
  say(shared, { t: 'vmBegin', component: 'a.y', req: 2, clip: 1, mic: 3 });
  r.world.accept = true;
  // 别的进程的组件、任何进程都没有的组件：回复 false，不交给核心；组件 id 不是字符串的不是消息，按失败回
  say(shared, { t: 'vmBegin', component: 'a.own', req: 3, clip: 2, mic: 0 });
  say(own, { t: 'vmBegin', component: 'a.x', req: 4, clip: 2, mic: 0 });
  say(shared, { t: 'vmBegin', component: 'a.none', req: 5, clip: 2, mic: 0 });
  shared?.emit('message', { t: 'vmBegin', component: 7, req: 6, clip: 2, mic: 0 });
  // 参数由核心收窄，此处原样交出
  say(own, { t: 'vmBegin', component: 'a.own', req: 7, clip: -1.5, mic: 9 });
  assert.deepEqual(r.mic, [['begin', 'a.x', 1, 0], ['begin', 'a.y', 1, 3], ['begin', 'a.own', -1.5, 9]]);
  assert.deepEqual(since(shared), [
    { t: 'reply', req: 1, value: true }, { t: 'reply', req: 2, value: false }, { t: 'reply', req: 3, value: false },
    { t: 'reply', req: 5, value: false }, { t: 'reply', req: 6, value: null, error: MALFORMED },
  ]);
  assert.deepEqual(since(own), [{ t: 'reply', req: 4, value: false }, { t: 'reply', req: 7, value: true }]);
  // 采样、结束、取消、组件已卸载
  const pcm = new Uint8Array([1, 2, 3, 4]);
  r.mic.length = 0;
  say(shared, { t: 'vmAudio', component: 'a.x', clip: 1, pcm });
  say(shared, { t: 'vmEnd', component: 'a.x', clip: 1 });
  say(shared, { t: 'vmCancel', component: 'a.y', clip: 1 });
  say(own, { t: 'vmAudio', component: 'a.own', clip: 2, pcm });
  say(own, { t: 'vmCancel', component: 'a.own', clip: 2 });
  say(shared, { t: 'vmForget', component: 'a.y' });
  // 不在发送方进程里的组件：不交给核心，也不回复
  say(own, { t: 'vmAudio', component: 'a.x', clip: 1, pcm });
  say(own, { t: 'vmEnd', component: 'a.y', clip: 1 });
  say(shared, { t: 'vmCancel', component: 'a.own', clip: 2 });
  say(shared, { t: 'vmEnd', component: 'a.none', clip: 1 });
  say(own, { t: 'vmForget', component: 'a.x' });
  shared?.emit('message', { t: 'vmAudio', component: null, clip: 1, pcm });
  assert.deepEqual(r.mic, [
    ['audio', 'a.x', 1, pcm], ['end', 'a.x', 1], ['cancel', 'a.y', 1], ['audio', 'a.own', 2, pcm], ['cancel', 'a.own', 2], ['forget', 'a.y'],
  ]);
  assert.equal(r.mic[0]?.[3], pcm);
  assert.deepEqual([since(shared).length, since(own).length], [5, 2]);
  // 未被当成其他种类的消息
  assert.deepEqual([r.relay.length, r.requests.length, r.panels.length, r.xr.length], [0, 0, 0, 0]);
});

test('组件不再由进程运行时交给核心 forget：移出列表的、条目有变化(进程将重新加载)的，进程退出或停止时其全部组件；无变化的、仅顺序变化的不计入', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const r = rig(t);
  const forgot = (): unknown[] => r.mic.flatMap(c => (c[0] === 'forget' ? [c[1]] : []));
  r.hosts.load([comp('a.x'), comp('a.y'), comp('a.z'), comp('a.w'), comp('a.own', true)]);
  assert.deepEqual(forgot(), []);
  // a.x 移出，a.y 的设置有变化，a.z 的入口文件有变化，a.w 和独立进程的 a.own 无变化
  const y = { ...comp('a.y'), config: { n: 1 } };
  const z = { ...comp('a.z'), mtime: 5 };
  r.hosts.load([y, z, comp('a.w'), comp('a.own', true)]);
  assert.deepEqual(forgot(), ['a.x', 'a.y', 'a.z']);
  // 仅顺序变化：不计入
  r.hosts.load([comp('a.w'), z, y, comp('a.own', true)]);
  assert.deepEqual(forgot(), ['a.x', 'a.y', 'a.z']);
  // 独立进程意外退出：其组件全部计入；重启后不再计入
  electron.forked[1]?.emit('exit', 1);
  assert.deepEqual(forgot().slice(3), ['a.own']);
  t.mock.timers.tick(1000);
  assert.equal(electron.forked.length, 3);
  assert.deepEqual(forgot().slice(3), ['a.own']);
  // 独立进程不在计划中(开始停止时即计入，不等进程退出)，共用进程移出 a.w
  r.hosts.load([z, y]);
  assert.deepEqual([electron.forked[2]?.killed, forgot().slice(3)], [false, ['a.own', 'a.own', 'a.w']]);
  // 进程卸载完成后退出：不重复计入
  say(electron.forked[2], { t: 'stopped' });
  electron.forked[2]?.emit('exit', 0);
  assert.equal(forgot().length, 6);
  // 共用进程的组件全部移出：进程开始停止，运行中的组件全部计入
  r.hosts.load([]);
  assert.deepEqual(forgot().slice(6), ['a.z', 'a.y']);
  void r.hosts.stop();
  assert.equal(forgot().length, 8);
});

test('进程发来的值先按信封收窄：种类不认识、发送组件不是字符串、缺请求号的不处理，各写一行警告(同一种限频)；带请求号的按失败回', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x')]);
  const [shared] = electron.forked;
  const sent = shared?.sent.length ?? 0;
  const bad: unknown[] = [
    null, 'text', 7, [], {}, { t: 5 }, { t: 'nope', component: 'a.x' },
    { t: 'rvServe', component: 7, name: 'keyboard' }, { t: 'rvServe', name: 'keyboard' },
    { t: 'pnOpen', id: 'a.clock', mode: 'frames' }, { t: 'state', component: null, value: 1 }, { t: 'log', text: 'hi' },
    { t: 'storage', component: 'a.x', call: { op: 'get', key: 'k' } }, { t: 'clipRead', req: 1.5 }, { t: 'rvResult', req: '3' },
    { t: 'xrAcquire', component: {}, lease: 1, options: {} },
  ];
  for (const m of bad) shared?.emit('message', m);
  assert.deepEqual([r.relay, r.panels, r.requests, r.states, r.xr, r.bus], [[], [], [], [], [], []]);
  assert.equal(shared?.sent.length, sent);
  assert.deepEqual(r.logged.filter(x => x.includes('malformed')), [
    'warn  component host sent a malformed message', 'warn  component host sent a malformed message (nope)',
    'warn  component host sent a malformed message (rvServe)', 'warn  component host sent a malformed message (pnOpen)',
    'warn  component host sent a malformed message (state)', 'warn  component host sent a malformed message (log)',
    'warn  component host sent a malformed message (storage)', 'warn  component host sent a malformed message (clipRead)',
    'warn  component host sent a malformed message (rvResult)', 'warn  component host sent a malformed message (xrAcquire)',
  ]);
  // 带请求号：按失败回
  shared?.emit('message', { t: 'rvCall', component: 7, req: 9, name: 'keyboard', method: 'm', args: [] });
  assert.deepEqual(shared?.sent.slice(sent), [{ t: 'reply', req: 9, value: null, error: MALFORMED }]);
  // 信封合格的仍处理；内容由处理它的部分收窄
  say(shared, { t: 'rvUse', name: 'keyboard', on: true });
  assert.equal(r.relay.length, 1);
});

test('信封合格而内容不合格的日志、加载结果、总线消息：文字不是字符串的日志、错误不是字符串的加载结果、频道不是字符串的总线消息丢弃并写警告；日志的级别不认识时按 info', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  const malformed = (kind: string): string => `warn  component host sent a malformed message (${kind})`;
  for (const level of [undefined, 'warn', 'error', 'debug', '', 7, {}]) shared?.emit('message', { t: 'log', component: 'a.x', text: `level ${JSON.stringify(level)}`, level });
  assert.deepEqual(r.logged, [
    'info a.x level undefined', 'warn a.x level "warn"', 'error a.x level "error"',
    'info a.x level "debug"', 'info a.x level ""', 'info a.x level 7', 'info a.x level {}',
  ]);

  r.logged.length = 0;
  shared?.emit('message', { t: 'log', component: 'a.x', text: { a: 1 }, level: 'error' });
  assert.deepEqual(r.logged, [malformed('log')]);

  // 加载结果：错误的类型不对时已记录的错误保持不变
  say(shared, { t: 'loaded', component: 'a.x', error: 'boom' });
  const changed = r.changed();
  r.logged.length = 0;
  for (const error of [{ message: 'x' }, 5, null]) shared?.emit('message', { t: 'loaded', component: 'a.x', error });
  assert.deepEqual([r.logged, [...r.hosts.errors], r.changed()], [[malformed('loaded')], [['a.x', 'boom']], changed]);
  // 不在本进程列表里的组件的加载结果不处理
  say(shared, { t: 'loaded', component: 'a.own', error: 'not here' });
  assert.deepEqual([r.logged.length, [...r.hosts.errors], r.changed()], [1, [['a.x', 'boom']], changed]);
  say(shared, { t: 'loaded', component: 'a.x' });
  assert.deepEqual([[...r.hosts.errors], r.changed()], [[], changed + 1]);
  // 成败由是否带 error 决定，和文字是否为空无关
  say(shared, { t: 'loaded', component: 'a.x', error: '' });
  assert.deepEqual([[...r.hosts.errors], r.logged.at(-1)], [[['a.x', '']], 'error a.x load failed: ']);
  say(shared, { t: 'loaded', component: 'a.x' });
  assert.equal(r.hosts.errors.size, 0);

  r.logged.length = 0;
  const sent = own?.sent.length;
  shared?.emit('message', { t: 'bus', channel: 5, data: 1 });
  assert.deepEqual([r.logged, r.bus, own?.sent.length], [[malformed('bus')], [], sent]);

  // 正在停止的进程的日志按同样的规则
  r.hosts.load([comp('a.x')]);
  r.logged.length = 0;
  own?.emit('message', { t: 'log', component: 'a.own', text: 'bye', level: 7 });
  own?.emit('message', { t: 'log', component: 'a.own', text: 7 });
  assert.deepEqual(r.logged, ['info a.own bye', malformed('log')]);
});

test('正在停止的进程发来的消息：虚拟麦克风调用不交给核心、不回复，远程服务、面板页面、通用请求、总线不处理；日志和组件数据照常处理，进程退出后亦然', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  // a.own 停用：其进程开始停止，交给核心 forget
  r.hosts.load([comp('a.x')]);
  assert.deepEqual([kinds(own).at(-1), own?.killed, r.mic], ['stop', false, [['forget', 'a.own']]]);
  const sent = [shared?.sent.length, own?.sent.length];
  const logged = r.logged.length;
  const calls: FromProcess[] = [
    { t: 'vmBegin', component: 'a.own', req: 1, clip: 7, mic: 0 },
    { t: 'vmAudio', component: 'a.own', clip: 7, pcm: new Uint8Array(4) },
    { t: 'vmEnd', component: 'a.own', clip: 7 },
    { t: 'vmCancel', component: 'a.own', clip: 7 },
    { t: 'vmForget', component: 'a.own' },
  ];
  const late: FromProcess[] = [
    ...calls,
    { t: 'rvServe', component: 'a.own', name: 'keyboard' },
    { t: 'pnOpen', component: 'a.own', id: 'a.clock', mode: 'frames' },
    { t: 'setOn', component: 'a.own', id: 'a.x', on: false },
    { t: 'bus', channel: 'c', data: 1 },
    { t: 'log', component: 'a.own', text: 'bye', level: 'warn' },
  ];
  for (const m of late) say(own, m);
  assert.deepEqual(r.mic, [['forget', 'a.own']]);
  assert.deepEqual([r.relay, r.panels, r.requests, r.bus], [[], [], [], []]);
  assert.deepEqual([shared?.sent.length, own?.sent.length], sent);
  assert.deepEqual(r.logged.slice(logged), ['warn a.own bye']);
  // 组件数据的请求回复至该进程自身
  say(own, { t: 'storage', component: 'a.own', req: 2, call: { op: 'get', key: 'k' } });
  assert.deepEqual([shared?.sent.length, own?.sent.slice(sent[1])], [sent[0], [{ t: 'reply', req: 2, value: null, error: '组件已卸载' }]]);
  // 卸载完成、进程退出之后发来的虚拟麦克风调用同样不处理
  say(own, { t: 'stopped' });
  own?.emit('exit', 0);
  assert.equal(own?.killed, true);
  for (const m of calls) say(own, m);
  assert.deepEqual(r.mic, [['forget', 'a.own']]);
  assert.deepEqual([shared?.sent.length, own?.sent.length], [sent[0], (sent[1] ?? 0) + 1]);
});

test('共用进程的组件全部移出后再次加入：旧进程迟到的消息不交给核心、不回复至新进程，状态栏项和加载错误不记录；新进程的消息照常处理', async t => {
  const r = rig(t);
  r.hosts.load([comp('a.x')]);
  const [first] = electron.forked;
  r.hosts.load([]);
  assert.deepEqual([kinds(first).at(-1), first?.killed, r.hosts.status], ['stop', false, 'idle']);
  const late = { led: 'wait', label: 'late' };
  say(first, { t: 'status', component: 'a.x', item: late });
  say(first, { t: 'loaded', component: 'a.x', error: 'late' });
  assert.deepEqual([[...r.status.items], [...r.hosts.errors]], [[], []]);
  // 旧进程退出之前不启动新进程，期间旧进程的虚拟麦克风调用不交给核心、不回复
  r.hosts.load([comp('a.x')]);
  r.mic.length = 0;
  const before = first?.sent.length ?? 0;
  say(first, { t: 'vmBegin', component: 'a.x', req: 1, clip: 7, mic: 0 });
  assert.deepEqual([electron.forked.length, r.mic, first?.sent.length], [1, [], before]);
  say(first, { t: 'stopped' });
  first?.emit('exit', 0);
  await new Promise(resolve => { setImmediate(resolve); });
  const second = electron.forked[1];
  assert.deepEqual([first?.killed, electron.forked.length, r.mic], [true, 2, []]);
  // 两个进程的请求编号各自从 1 起计：旧进程的回复不得发送至新进程
  say(first, { t: 'vmBegin', component: 'a.x', req: 1, clip: 7, mic: 0 });
  say(first, { t: 'storage', component: 'a.x', req: 2, call: { op: 'get', key: 'k' } });
  say(first, { t: 'status', component: 'a.x', item: late });
  assert.deepEqual(r.mic, []);
  assert.deepEqual(kinds(second), STARTED);
  assert.deepEqual(first?.sent.slice(before), [{ t: 'reply', req: 2, value: null, error: '组件已卸载' }]);
  assert.deepEqual([...r.status.items], []);
  say(second, { t: 'vmBegin', component: 'a.x', req: 1, clip: 7, mic: 0 });
  const ok = { led: 'ok', label: 'ok' };
  say(second, { t: 'status', component: 'a.x', item: ok });
  assert.deepEqual(r.mic, [['begin', 'a.x', 7, 0]]);
  assert.deepEqual(since(second), [{ t: 'reply', req: 1, value: true }]);
  assert.deepEqual([...r.status.items], [['a.x', ok]]);
});
