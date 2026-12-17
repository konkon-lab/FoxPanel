import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { electron, resetElectron, type FakeProcess } from './comp-helpers.ts';
import type { ComponentHost } from '../src/main/components/host.ts';
import type { HostsComponent } from '../src/main/components/hosts.ts';
import { ComponentStorage } from '../src/main/components/storage.ts';
import { Diagnostics } from '../src/main/diagnostics.ts';
import type { AppInfo, AppRequest, FromProcess, PanelRequest, RelayRequest } from '../src/shared/host-protocol.ts';
import type { PanelInfo } from '../src/shared/types.ts';
import type { XrRequest } from '../src/shared/xr-thread.ts';

// host.ts 导入 electron：在假接口装好之后加载
const { ComponentHosts } = await import('../src/main/components/hosts.ts');

// 一个主进程组件；own 为真时独占一个进程，指定 group 时运行于同名进程
const comp = (id: string, own = false, group = own ? id : ''): HostsComponent => ({ id, file: `${id}.js`, mtime: 0, config: {}, exposed: {}, group });
const say = (p: FakeProcess | undefined, m: FromProcess): void => void p?.emit('message', m);
const kinds = (p: FakeProcess | undefined): unknown[] => (p?.sent ?? []).map(m => (m as { t: string }).t);

interface Rig {
  hosts: InstanceType<typeof ComponentHosts>;
  info(next: AppInfo): void;      // 更换 deps.info 的返回值
  changed(): number;              // deps.changed 被调了几次
  gone: ComponentHost[];          // deps.gone 收到的进程
  bus: [string, unknown][];       // 转给页面的总线消息
  states: [string, unknown][];    // deps.state 收到的组件状态
  relay: [RelayRequest, ComponentHost][];     // deps.relay 收到的消息和发它的进程
  requests: [AppRequest, ComponentHost][];    // deps.request 收到的消息和发它的进程
  panels: [PanelRequest, ComponentHost][];    // deps.panels 收到的消息和发它的进程
  xr: [XrRequest, ComponentHost][];           // deps.xr 收到的消息和发它的进程
  logged: string[];              // 运行日志里的行：「级别 来源 内容」
}

// 进程启动时带给它的应用信息
const INFO: AppInfo = { version: '1.2.3', packaged: false, locale: 'ja', components: [] };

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
  const gone: ComponentHost[] = [];
  const bus: [string, unknown][] = [];
  const states: [string, unknown][] = [];
  const relay: Rig['relay'] = [];
  const requests: Rig['requests'] = [];
  const panels: Rig['panels'] = [];
  const xr: Rig['xr'] = [];
  const logged: string[] = [];
  const hosts = new ComponentHosts({
    diagnostics: new Diagnostics(path.join(dir, 'diagnostics.json'), INFO.version, () => assert.fail('写入诊断记录失败')),
    file: 'component-host.js', shared: {}, dataDir: dir, appDir: dir, storage: new ComponentStorage(dir),
    log: (text, level = 'info', source = '') => void logged.push(`${level} ${source} ${text}`),
    logs: () => [], panels: (m, h) => panels.push([m, h]), panelList: () => PANELS,
    bus: (channel, data) => bus.push([channel, data]), state: (id, value) => states.push([id, value]), changed: () => { changed++; }, gone: h => gone.push(h),
    info: () => info, relay: (m, h) => relay.push([m, h]), request: (m, h) => requests.push([m, h]),
    xr: (m, h) => xr.push([m, h]),
  });
  t.after(() => {
    void hosts.stop();
    for (const p of electron.forked) p.emit('exit', 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { hosts, info: next => { info = next; }, changed: () => changed, gone, bus, states, relay, requests, panels, xr, logged };
}

test('分进程：共用进程和 process: own 的各一个，写了同一个进程名的在同一个进程里；计划中不存在的独立进程予以停止并发出通知，其上报的状态栏项不再计入', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  assert.deepEqual(electron.forked.map(p => p.name), ['FoxPanel 组件', 'FoxPanel a.own']);
  assert.deepEqual([kinds(shared), kinds(own)], [['load', 'logs'], ['load', 'logs']]);
  assert.equal(r.hosts.status, 'running');
  say(own, { t: 'status', id: 'a.own', item: { text: 'ok' } });

  const before = r.changed();
  r.hosts.load([comp('a.x')]);
  // 先令进程卸载组件，卸载完成后结束进程
  assert.deepEqual([kinds(own).at(-1), own?.killed], ['stop', false]);
  say(own, { t: 'stopped' });
  assert.equal(own?.killed, true);
  assert.equal(shared?.killed, false);
  assert.equal(r.changed(), before + 1);
  assert.equal(r.gone.length, 1);
  assert.deepEqual([...r.hosts.items], []);
  // 被停止的进程退出：不视为崩溃，不重启
  own?.emit('exit', 0);
  assert.deepEqual([electron.forked.length, r.hosts.status, r.gone.length], [2, 'running', 1]);
  // 计划没变：不通知
  r.hosts.load([comp('a.x')]);
  assert.equal(r.changed(), before + 1);
  // 写了同一个进程名的两个组件在同一个进程里，交给进程的条目里没有 group
  r.hosts.load([comp('a.x'), comp('a.one', false, 'voice'), comp('a.two', false, 'voice')]);
  assert.equal(electron.forked.length, 3);
  const loaded = electron.forked[2]?.sent[0] as { t: string; components: Record<string, unknown>[] } | undefined;
  assert.deepEqual([loaded?.t, loaded?.components.map(c => [c['id'], 'group' in c])], ['load', [['a.one', false], ['a.two', false]]]);
  assert.equal(r.changed(), before + 1);
});

test('停止进程：等待组件卸载期间处理其组件数据和日志，其余消息忽略；组件已卸载的数据不写入；超过 5 秒时结束进程', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t);
  const info: AppInfo = { ...INFO, components: [{ id: 'a.own' } as AppInfo['components'][number]] };
  r.info(info);
  r.hosts.load([comp('a.own', true), comp('a.gone', false, 'a.own')]);
  const own = electron.forked.at(-1);
  r.hosts.load([]);
  say(own, { t: 'storage', id: 'a.own', req: 1, call: { op: 'set', key: 'k', value: 2 } });
  say(own, { t: 'storage', id: 'a.gone', req: 2, call: { op: 'set', key: 'k', value: 2 } });
  assert.deepEqual(own?.sent.slice(-2), [{ t: 'reply', req: 1, value: null }, { t: 'reply', req: 2, value: null, error: '组件已卸载' }]);
  say(own, { t: 'log', id: 'a.own', text: 'saved' });
  say(own, { t: 'bus', channel: 'a.own/x', data: 1 });
  say(own, { t: 'status', id: 'a.own', item: { text: 'late' } });
  assert.deepEqual([r.logged, r.bus, [...r.hosts.items]], [['info a.own saved'], [], []]);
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
  assert.deepEqual((second?.sent[0] as { components: { mtime: number }[] }).components.map(c => c.mtime), [1]);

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
  const watch = { t: 'diagnostics', id: 't.reader', action: 'watch', token: 1 } as const;
  say(first, watch);
  say(shared, watch);
  say(shared, { t: 'loaded', id: 't.source', error: 'private' });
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
  assert.deepEqual(kinds(electron.forked[3]), ['load', 'logs']);
});

test('崩溃：清除进程上报的状态栏项，1 秒后重启；1 分钟内第 3 次崩溃时停止，等待手动重启', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const r = rig(t);
  r.hosts.load([comp('a.x')]);
  const first = electron.forked[0];
  say(first, { t: 'status', id: 'a.x', item: { text: 'ok' } });
  say(first, { t: 'loaded', id: 'a.x', error: 'boom' });
  assert.equal(r.hosts.errors.get('a.x'), 'boom');
  assert.deepEqual(r.logged, ['error a.x load failed: boom']);
  first?.emit('exit', 1);
  assert.deepEqual([r.hosts.status, [...r.hosts.items], r.gone.length], ['restarting', [], 1]);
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
  t.mock.timers.tick(60_000);
  assert.equal(electron.forked.length, 3);
  // 再次加载相同计划：已停止的进程不自动启动
  r.hosts.load([comp('a.x')]);
  assert.equal(electron.forked.length, 3);
  r.hosts.restart();
  assert.deepEqual([electron.forked.length, r.hosts.status, r.hosts.errors.size], [4, 'running', 0]);
});

test('组件数据的请求：结果和错误都回 reply', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x')]);
  const p = electron.forked[0];
  say(p, { t: 'storage', id: 'a.x', req: 1, call: { op: 'set', key: 'k', value: 1 } });
  say(p, { t: 'storage', id: 'a.x', req: 2, call: { op: 'get', key: 'k' } });
  // 组件进程发来的操作不认识
  p?.emit('message', { t: 'storage', id: 'a.x', req: 3, call: { op: 'clear', key: 'k' } });
  say(p, { t: 'storage', id: '../x', req: 4, call: { op: 'get', key: 'k' } });
  assert.deepEqual(p?.sent.slice(2), [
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

test('组件的状态：只收进程正在运行的组件发的，按收到的先后交给宿主；组件移出列表、进程退出时清空，之后迟到的不收', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.y'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  say(shared, { t: 'state', id: 'a.x', value: { n: 1 } });
  say(shared, { t: 'bus', channel: 'a.x/c', data: 1 });
  say(shared, { t: 'state', id: 'a.own', value: 'not here' });
  say(own, { t: 'state', id: 'a.own', value: 2 });
  // 重载期间：卸载完发清空，加载后发新的
  say(shared, { t: 'state', id: 'a.x', value: null });
  say(shared, { t: 'state', id: 'a.x', value: { n: 2 } });
  assert.deepEqual(r.states, [['a.x', { n: 1 }], ['a.own', 2], ['a.x', null], ['a.x', { n: 2 }]]);
  assert.deepEqual(r.bus, [['a.x/c', 1]]);

  r.states.length = 0;
  r.hosts.load([comp('a.y'), comp('a.own', true)]);
  assert.deepEqual(r.states, [['a.x', null]]);
  say(shared, { t: 'state', id: 'a.x', value: { n: 3 } });
  say(shared, { t: 'state', id: 'a.x', value: null });
  assert.deepEqual(r.states, [['a.x', null]]);

  r.states.length = 0;
  own?.emit('exit', 1);
  assert.deepEqual(r.states, [['a.own', null]]);
  r.states.length = 0;
  void r.hosts.stop();
  assert.deepEqual(r.states, [['a.y', null]]);
});

test('进程启动时 load 携带运行标识、应用信息和面板目录，之后应用信息和面板目录变化时发送至全部进程', t => {
  const r = rig(t);
  r.hosts.load([comp('a.x'), comp('a.own', true)]);
  const [shared, own] = electron.forked;
  for (const p of [shared, own]) {
    const load = p?.sent[0] as { t: string; info: AppInfo; panels: PanelInfo[] };
    assert.deepEqual(load.info, INFO);
    assert.deepEqual(load.panels, PANELS);
    assert.deepEqual(Object.keys(load).sort(), ['appDir', 'components', 'dataDir', 'info', 'panels', 'run', 'shared', 't']);
  }
  const next: AppInfo = { ...INFO, locale: 'en', packaged: true };
  r.hosts.info(next);
  assert.deepEqual([shared?.sent.at(-1), own?.sent.at(-1)], [{ t: 'info', info: next }, { t: 'info', info: next }]);
  const list = [CLOCK, { ...CLOCK, id: 'a.notes' }];
  r.hosts.panels(list);
  assert.deepEqual([shared?.sent.at(-1), own?.sent.at(-1)], [{ t: 'pnList', panels: list }, { t: 'pnList', panels: list }]);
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
    // 画布页面的两条
    { t: 'pnCanvas', component: 'a.own', entry: 'canvas.js', width: 640, height: 360, scale: 1, fps: 30 },
    { t: 'pnResize', component: 'a.own', id: 'a.own/canvas.js', width: 800, height: 450 },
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
  const asked: XrRequest[] = [{ t: 'xrAcquire', component: 'a.own', lease: 1, options: { spaces: ['raw'] } }, { t: 'xrRelease', component: 'a.own', lease: 1 }];
  for (const m of asked) say(own, m);
  say(shared, { t: 'xrAcquire', component: 'a.x', lease: 1, options: {} });
  assert.deepEqual(r.xr.map(([m]) => m), [...asked, { t: 'xrAcquire', component: 'a.x', lease: 1, options: {} }]);
  const [ownHost, sharedHost] = [r.xr[0]?.[1], r.xr[2]?.[1]];
  assert.ok(ownHost && sharedHost && ownHost !== sharedHost && r.xr[1]?.[1] === ownHost);
  assert.deepEqual([r.relay.length, r.requests.length, r.panels.length], [0, 0, 0]);
});
