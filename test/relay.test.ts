import test from 'node:test';
import assert from 'node:assert/strict';
import { createIpc, type IpcEvent, type IpcHandler } from '../src/main/ipc.ts';
import { ARGS_MAX, CALL_MAX_MS, CALL_MS, ServiceRelay, type RelayHost } from '../src/main/relay.ts';
import { Senders } from '../src/main/senders.ts';
import type { ToProcess } from '../src/shared/host-protocol.ts';
import { IPC } from '../src/shared/types.ts';
import { fromProcess } from '../components/_shared/ime-services.ts';

type Invoke = Extract<ToProcess, { t: 'rvInvoke' }>;

// 假的组件进程：记下发给它的消息和回复；runs 里是它加载的组件
interface FakeHost extends RelayHost {
  posted: ToProcess[];
  replies: unknown[][];
  invokes(): Invoke[];                       // 收到的调用
  states(name: string): unknown[];           // 收到的 name 的状态
  seen(name: string): unknown[][];           // 收到的 name 的状态和生效的提供方([状态, 组件 id])
  actives(): string[];                       // 收到的生效通知(「名字 组件 on / off」)
}

function fakeHost(...components: string[]): FakeHost {
  const posted: ToProcess[] = [];
  const replies: unknown[][] = [];
  return {
    posted, replies,
    post: m => { posted.push(m); },
    reply: (req, value, error) => { replies.push(error === undefined ? [req, value] : [req, value, error]); },
    runs: id => components.includes(id),
    invokes: () => posted.filter(m => m.t === 'rvInvoke'),
    states: name => posted.flatMap(m => (m.t === 'rvState' && m.name === name ? [m.state] : [])),
    seen: name => posted.flatMap(m => (m.t === 'rvState' && m.name === name ? [[m.state, m.provider]] : [])),
    actives: () => posted.flatMap(m => (m.t === 'rvActive' ? [`${m.name} ${m.component} ${m.on ? 'on' : 'off'}`] : [])),
  };
}

// 测试里的页面(webContents 的 id)：面板页面的组件可访问 keyboard，媒体页面的组件可访问 keyboard 和 clock，主窗口不接入远程服务
const SHELL = 2;
const MEDIA = 3;
const WINDOW = 1;

interface Rig {
  relay: ServiceRelay;
  senders: Senders;
  order: string[];                           // 开着的组件，按组件顺序
  provides: Record<string, string[]>;        // 组件 id → 清单的 provides
  logs: string[];                            // 写出的日志(「级别 来源: 内容」)
  clock: { now: number };
  pageStates: [number, string, unknown][];   // 发给页面的状态(页面、名字、状态)
  pageWho: (string | null)[];                // 和 pageStates 一一对应：一起发的生效提供方的组件 id
  changed(): number;                         // changed 被叫的次数
  // 以 sender 这个页面的身份调页面一侧的通道
  fire(channel: string, sender: number, ...args: unknown[]): unknown;
}

function rig(): Rig {
  const senders = new Senders();
  senders.add(WINDOW, 'window');
  senders.addPanel(SHELL, 'a.shell', ['a.shell'], ['keyboard']);
  senders.add(MEDIA, 'media', ['a.asr'], ['keyboard', 'clock']);
  const order = ['a.ime', 'b.ime', 'a.clock', 'a.user'];
  const provides: Record<string, string[]> = { 'a.ime': ['keyboard'], 'b.ime': ['keyboard'], 'a.clock': ['clock'] };
  const logs: string[] = [];
  const clock = { now: 1_000_000 };
  const pageStates: [number, string, unknown][] = [];
  const pageWho: (string | null)[] = [];
  let changes = 0;
  const log = (text: string, level = 'info', source = ''): void => { logs.push(`${level} ${source}: ${text}`); };
  const relay = new ServiceRelay({
    providers: name => order.filter(id => provides[id]?.includes(name)),
    // 此测试环境中生效的提供者为顺序最前者
    serving: name => order.find(id => provides[id]?.includes(name)),
    senders, log, now: () => clock.now,
    changed: () => { changes++; },
    toPage: (id, name, state, provider) => {
      pageStates.push([id, name, state]);
      pageWho.push(provider);
    },
  });
  const handlers = new Map<string, IpcHandler>();
  relay.registerIpc(createIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => handlers.set(channel, fn) },
    senders, log, now: () => clock.now,
  }));
  const fire: Rig['fire'] = (channel, sender, ...args) => {
    const fn = handlers.get(channel);
    assert.ok(fn, channel);
    const frame = {};
    const e: IpcEvent = { sender: { id: sender, mainFrame: frame }, senderFrame: frame };
    return fn(e, ...args);
  };
  return { relay, senders, order, provides, logs, clock, pageStates, pageWho, changed: () => changes, fire };
}

// host 收到的 name 的提供方名单
const lists = (host: FakeHost, name: string): unknown[] => host.posted.flatMap(m => (m.t === 'rvList' && m.name === name ? [m.list] : []));

// 登记成提供方并发布一份状态
function serve(r: Rig, host: FakeHost, component: string, name: string, state: unknown): void {
  r.relay.message({ t: 'rvServe', component, name }, host);
  r.relay.message({ t: 'rvState', component, name, state }, host);
}

test('登记：清单 provides 里没有这个名字、组件关着、组件不在这个进程里，都不登记并写警告', () => {
  const r = rig();
  const host = fakeHost('a.ime', 'a.user', 'c.off');
  const user = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  // provides 里没有 keyboard
  serve(r, host, 'a.user', 'keyboard', { n: 1 });
  // provides 里有，但组件关着(不在开着的组件里)
  r.provides['c.off'] = ['keyboard'];
  serve(r, host, 'c.off', 'keyboard', { n: 2 });
  // 开着、provides 里有，但发消息的进程里没有这个组件
  serve(r, user, 'a.ime', 'keyboard', { n: 3 });
  assert.equal(r.relay.state('keyboard'), null);
  assert.deepEqual(user.states('keyboard'), [null]);
  assert.deepEqual(r.logs, [
    'warn a.user: cannot serve keyboard: the component is off or does not list it in provides',
    'warn c.off: cannot serve keyboard: the component is off or does not list it in provides',
    'warn a.ime: cannot serve keyboard: the component is off or does not list it in provides',
  ]);
  // 未成功登记的无法调用
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', method: 'act', args: [] }, user);
  assert.deepEqual(user.replies, [[1, null, '没有提供 keyboard 的组件']]);
  assert.deepEqual(host.invokes(), []);
  // 合格的登记上
  serve(r, host, 'a.ime', 'keyboard', { n: 4 });
  assert.deepEqual(r.relay.state('keyboard'), { n: 4 });
  assert.equal(r.logs.length, 3);
  // 没登记上的不告诉生效没有，登记上的告诉一次
  assert.deepEqual([host.actives(), user.actives()], [['keyboard a.ime on'], []]);
});

test('生效信号：登记时通知一次；排在后面的待命，最前者停用、顺序变化时分别收到变化，无变化不重发；撤销登记后排在后面的不接替', () => {
  const r = rig();
  const first = fakeHost('a.ime');
  const second = fakeHost('b.ime');
  const user = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  // 排在后面的先登记：待命
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, second);
  assert.deepEqual([second.actives(), first.actives()], [['keyboard b.ime off'], []]);
  // 排在最前者完成登记：其生效；待命者无变化，不重发
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, first);
  assert.deepEqual([first.actives(), second.actives()], [['keyboard a.ime on'], ['keyboard b.ime off']]);
  // 发布状态、订阅、调用都不带来通知
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: 1 }, first);
  r.relay.message({ t: 'rvState', component: 'b.ime', name: 'keyboard', state: 2 }, second);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [] }, user);
  assert.deepEqual([first.actives().length, second.actives().length], [1, 1]);
  // 排在最前的组件停用：其转为待命，后一个提供者生效
  r.order.splice(r.order.indexOf('a.ime'), 1);
  r.relay.sync();
  assert.deepEqual([first.actives().slice(1), second.actives().slice(1)], [['keyboard a.ime off'], ['keyboard b.ime on']]);
  // 没变化的 sync、重新打开并排到后面：都不重发
  r.relay.sync();
  r.order.push('a.ime');
  r.relay.sync();
  assert.deepEqual([first.actives().length, second.actives().length], [2, 2]);
  // 顺序调回最前：换回来
  r.order.unshift(...r.order.splice(r.order.indexOf('a.ime'), 1));
  r.relay.sync();
  assert.deepEqual([first.actives().slice(2), second.actives().slice(2)], [['keyboard a.ime on'], ['keyboard b.ime off']]);
  // 生效者撤销登记：该服务名无提供方，排在后面的仍待命；已撤销者不通知
  r.relay.message({ t: 'rvClose', component: 'a.ime', name: 'keyboard' }, first);
  assert.deepEqual([r.relay.state('keyboard'), first.actives().length, second.actives().length], [null, 3, 3]);
  // 再登记：再告诉一次；没撤就再登记一次的也再告诉一次
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, first);
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, first);
  assert.deepEqual([first.actives().slice(3), second.actives().length], [['keyboard a.ime on', 'keyboard a.ime on'], 3]);
  // 待命者撤销后重新登记：仍为待命，通知一次
  r.relay.message({ t: 'rvClose', component: 'b.ime', name: 'keyboard' }, second);
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, second);
  assert.deepEqual([second.actives().slice(3), first.actives().length], [['keyboard b.ime off'], 5]);
  // 订阅方一条通知都收不到
  assert.deepEqual(user.actives(), []);
});

test('生效信号：同一进程中两个组件登记同一服务名时分别接收通知，转为待命的通知先于转为生效的通知；只发给登记所在的进程', () => {
  const r = rig();
  const both = fakeHost('a.ime', 'b.ime');
  const other = fakeHost('a.clock');
  const user = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, other);
  r.relay.message({ t: 'rvServe', component: 'a.clock', name: 'clock' }, other);
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, both);
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, both);
  assert.deepEqual(both.actives(), ['keyboard a.ime on', 'keyboard b.ime off']);
  assert.deepEqual([other.actives(), user.actives()], [['clock a.clock on'], []]);
  // 顺序换了，b.ime 排到最前
  r.order.unshift(...r.order.splice(r.order.indexOf('b.ime'), 1));
  r.relay.sync();
  assert.deepEqual(both.actives().slice(2), ['keyboard a.ime off', 'keyboard b.ime on']);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [1] }, user);
  assert.deepEqual(both.invokes().map(m => m.component), ['b.ime']);
  // 别的名字的登记、订阅了这个名字的进程都没收到
  assert.deepEqual([other.actives(), user.actives()], [['clock a.clock on'], []]);
  // 生效的组件停用：同一进程中的另一组件接替生效
  r.order.splice(r.order.indexOf('b.ime'), 1);
  r.relay.sync();
  assert.deepEqual(both.actives().slice(4), ['keyboard b.ime off', 'keyboard a.ime on']);
});

test('生效信号：提供方的进程退出不往它那里发；排在最前的提供者进程退出时，后续提供者仍待命，其重启后再次登记时通知一次', () => {
  const r = rig();
  const first = fakeHost('a.ime');
  const second = fakeHost('b.ime');
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, first);
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, second);
  const before = first.posted.length;
  r.relay.hostGone(first);
  assert.deepEqual([first.posted.length, second.actives(), r.relay.state('keyboard')], [before, ['keyboard b.ime off'], null]);
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, first);
  assert.deepEqual([first.actives(), second.actives()], [['keyboard a.ime on', 'keyboard a.ime on'], ['keyboard b.ime off']]);
  // 待命提供者的进程退出：生效者不受影响；其退出期间最前的组件停用，该服务名无提供方，其重启并完成登记后即生效
  r.relay.hostGone(second);
  assert.equal(first.actives().length, 2);
  r.order.splice(r.order.indexOf('a.ime'), 1);
  r.relay.sync();
  assert.deepEqual(first.actives().slice(2), ['keyboard a.ime off']);
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, second);
  assert.deepEqual(second.actives().slice(1), ['keyboard b.ime on']);
});

test('登记：同名提供者仅组件顺序最前且已启用者生效；其停止、停用或顺序变化时，由后续已登记者接替', () => {
  const r = rig();
  const first = fakeHost('a.ime');
  const second = fakeHost('b.ime');
  const user = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  // 排在后面的先登记：不生效，它的状态订阅方看不到，调用到不了它
  serve(r, second, 'b.ime', 'keyboard', { from: 'b' });
  // 待命不记录日志：是否待命由生效信号和组件页的待命提示反映
  assert.deepEqual(r.logs, []);
  assert.equal(r.relay.state('keyboard'), null);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [1] }, user);
  assert.deepEqual(second.invokes(), []);
  // 排最前的登记上：生效的是它(登记上时订阅方收到一份：提供方有了、状态还是 null；发布时收到状态)
  serve(r, first, 'a.ime', 'keyboard', { from: 'a' });
  assert.deepEqual(r.relay.state('keyboard'), { from: 'a' });
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [2] }, user);
  assert.deepEqual([first.invokes().map(m => m.args), second.invokes()], [[[2]], []]);
  // 后面那个再发布：订阅方收不到
  r.relay.message({ t: 'rvState', component: 'b.ime', name: 'keyboard', state: { from: 'b2' } }, second);
  assert.deepEqual(user.seen('keyboard'), [[null, null], [null, 'a.ime'], [{ from: 'a' }, 'a.ime']]);
  // 排在最前者停用(不在已启用组件中)：后一个提供者接替，订阅方收到其最近发布的状态
  r.order.splice(r.order.indexOf('a.ime'), 1);
  r.relay.sync();
  assert.deepEqual(user.seen('keyboard').slice(3), [[{ from: 'b2' }, 'b.ime']]);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [3] }, user);
  assert.deepEqual(second.invokes().map(m => [m.component, m.args]), [['b.ime', [3]]]);
  // 关掉的那个再发布：不算
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { from: 'a2' } }, first);
  assert.deepEqual(r.relay.state('keyboard'), { from: 'b2' });
  // 重新打开并排到后面：生效的还是 b.ime；顺序调回最前：换回 a.ime(它之前登记过，没撤)
  r.order.push('a.ime');
  r.relay.sync();
  assert.deepEqual(r.relay.state('keyboard'), { from: 'b2' });
  r.order.unshift(...r.order.splice(r.order.indexOf('a.ime'), 1));
  r.relay.sync();
  assert.deepEqual(r.relay.state('keyboard'), { from: 'a2' });
  // 生效者撤销登记：排在最前的已启用提供者未登记时该服务名无提供方(后续提供者不接替)
  r.relay.message({ t: 'rvClose', component: 'a.ime', name: 'keyboard' }, first);
  assert.equal(r.relay.state('keyboard'), null);
  assert.equal(user.states('keyboard').at(-1), null);
  // 没变化的 sync 不重发
  const before = user.posted.length;
  r.relay.sync();
  assert.equal(user.posted.length, before);
});

test('状态：仅发给订阅该服务名的进程和页面；后订阅者在订阅时收到当前状态；退订后不再收到', () => {
  const r = rig();
  const ime = fakeHost('a.ime', 'a.clock');
  const early = fakeHost('a.user');
  const late = fakeHost('a.user');
  const never = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, early);
  r.relay.message({ t: 'rvUse', name: 'clock', on: true }, never);
  assert.equal(r.fire(IPC.relayUse, SHELL, 'keyboard', true), undefined);
  assert.deepEqual([early.states('keyboard'), r.pageStates], [[null], [[SHELL, 'keyboard', null]]]);
  serve(r, ime, 'a.ime', 'keyboard', { text: 'a' });
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { text: 'ab' } }, ime);
  // 晚来的进程和页面：订阅时各补一份当前的
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, late);
  r.fire(IPC.relayUse, MEDIA, 'keyboard', true);
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { text: 'abc' } }, ime);
  // 早来的：登记上时收到一份(提供方有了，状态还是 null)，之后每次发布一份
  assert.deepEqual(early.states('keyboard'), [null, null, { text: 'a' }, { text: 'ab' }, { text: 'abc' }]);
  assert.deepEqual(late.states('keyboard'), [{ text: 'ab' }, { text: 'abc' }]);
  assert.deepEqual(r.pageStates.filter(([id]) => id === SHELL).map(([, , s]) => s), [null, null, { text: 'a' }, { text: 'ab' }, { text: 'abc' }]);
  assert.deepEqual(r.pageStates.filter(([id]) => id === MEDIA), [[MEDIA, 'keyboard', { text: 'ab' }], [MEDIA, 'keyboard', { text: 'abc' }]]);
  // 没订阅 keyboard 的进程、提供方自己所在的进程都收不到；其他服务名的状态互不影响
  assert.deepEqual([never.states('keyboard'), ime.states('keyboard')], [[], []]);
  serve(r, ime, 'a.clock', 'clock', '12:00');
  assert.deepEqual([never.states('clock'), early.states('clock'), late.states('clock')], [[null, null, '12:00'], [], []]);
  assert.equal(r.pageStates.filter(([, name]) => name === 'clock').length, 0);
  // 退订：进程和页面都收不到
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: false }, early);
  r.fire(IPC.relayUse, SHELL, 'keyboard', false);
  const pages = r.pageStates.length;
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { text: '' } }, ime);
  assert.equal(early.states('keyboard').length, 5);
  assert.deepEqual(late.states('keyboard').at(-1), { text: '' });
  assert.deepEqual(r.pageStates.slice(pages), [[MEDIA, 'keyboard', { text: '' }]]);
});

test('页面：该页面的组件无法访问清单中未声明的远程服务；主窗口和没登记的窗口都用不了；页面关了、换了加载列表后不给它发', async () => {
  const r = rig();
  const host = fakeHost('a.ime', 'a.clock');
  serve(r, host, 'a.ime', 'keyboard', { text: 'k' });
  serve(r, host, 'a.clock', 'clock', '12:00');
  // 面板页面的组件只写了 keyboard：订阅和调用 clock 都被拒，clock 的提供方收不到调用
  assert.throws(() => r.fire(IPC.relayUse, SHELL, 'clock', true), /不允许调用/);
  assert.throws(() => r.fire(IPC.relayCall, SHELL, 'clock', 'set', ['13:00'], true), /不允许调用/);
  assert.throws(() => r.fire(IPC.relayCall, SHELL, 'clock', 'set', ['13:00'], false), /不允许调用/);
  // 名字不是字符串、主窗口、没登记的窗口
  assert.throws(() => r.fire(IPC.relayUse, SHELL, ['keyboard'], true), /不允许调用/);
  assert.throws(() => r.fire(IPC.relayUse, WINDOW, 'keyboard', true), /不允许调用/);
  assert.throws(() => r.fire(IPC.relayCall, WINDOW, 'keyboard', 'act', [], false), /不允许调用/);
  assert.throws(() => r.fire(IPC.relayCall, 9, 'keyboard', 'act', [], false), /不允许调用/);
  assert.deepEqual([host.invokes(), r.pageStates], [[], []]);
  assert.deepEqual(r.logs.filter(l => l.includes('refused')), [
    `warn : ipc ${IPC.relayUse} refused: remote service is not declared by a component loaded on the panel page`,
    `warn : ipc ${IPC.relayCall} refused: remote service is not declared by a component loaded on the panel page`,
    `warn : ipc ${IPC.relayUse} refused: sender window is not allowed`,
    `warn : ipc ${IPC.relayCall} refused: sender window is not allowed`,
    `warn : ipc ${IPC.relayCall} refused: sender unknown is not allowed`,
  ]);
  // 媒体页面的组件写了 clock：能订阅、能调
  r.fire(IPC.relayUse, MEDIA, 'clock', true);
  r.fire(IPC.relayUse, SHELL, 'keyboard', true);
  assert.deepEqual(r.pageStates, [[MEDIA, 'clock', '12:00'], [SHELL, 'keyboard', { text: 'k' }]]);
  const asked = r.fire(IPC.relayCall, MEDIA, 'clock', 'set', ['13:00'], true);
  const sent = host.invokes().at(-1);
  assert.deepEqual([sent?.name, sent?.component, sent?.method, sent?.args], ['clock', 'a.clock', 'set', ['13:00']]);
  r.relay.message({ t: 'rvResult', req: sent?.req ?? -1, value: 'ok' }, host);
  assert.equal(await asked, 'ok');
  // 媒体页面的加载列表变更后，新组件无权访问 clock：订阅过也不给它发；面板页面关了：不给它发
  r.senders.loadMedia(['a.tts'], ['keyboard']);
  r.senders.remove(SHELL);
  const before = r.pageStates.length;
  r.relay.message({ t: 'rvState', component: 'a.clock', name: 'clock', state: '13:00' }, host);
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { text: 'k2' } }, host);
  assert.equal(r.pageStates.length, before);
  // 之后同一个 id 的新页面没订阅过，也收不到
  r.senders.addPanel(SHELL, 'a.shell', ['a.shell'], ['keyboard']);
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { text: 'k3' } }, host);
  assert.equal(r.pageStates.length, before);
});

test('调用：附带核心填写的调用者；带 req 的等待提供方返回结果，结果和错误分别返回给发起方', async () => {
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user', 'a.other');
  serve(r, ime, 'a.ime', 'keyboard', {});
  // 组件进程发的：调用者是发消息的组件和 process
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 7, name: 'keyboard', method: 'insert', args: ['hi', { deep: [1] }] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.other', req: 8, name: 'keyboard', method: 'boom', args: [] }, user);
  // 页面发的：面板页面的调用者是面板 id，媒体页面的分不出是哪个组件
  const fromPage = r.fire(IPC.relayCall, SHELL, 'keyboard', 'act', [{ kind: 'send' }], true);
  const fromMedia = assert.rejects(r.fire(IPC.relayCall, MEDIA, 'keyboard', 'dictated', ['x', true], true) as Promise<unknown>, /not a dictation source/);
  const [a, b, c, d] = ime.invokes();
  assert.deepEqual([a, b, c, d].map(m => m?.caller), [
    { component: 'a.user', where: 'process' }, { component: 'a.other', where: 'process' },
    { component: 'a.shell', where: 'panel' }, { component: '', where: 'media' },
  ]);
  assert.deepEqual(a, { t: 'rvInvoke', req: a?.req, name: 'keyboard', component: 'a.ime', method: 'insert', args: ['hi', { deep: [1] }], caller: { component: 'a.user', where: 'process' } });
  assert.equal(new Set([a, b, c, d].map(m => m?.req)).size, 4);
  // 提供方返回结果：按请求号分别返回，返回顺序不必与调用顺序一致
  r.relay.message({ t: 'rvResult', req: d?.req ?? -1, error: 'not a dictation source' }, ime);
  r.relay.message({ t: 'rvResult', req: b?.req ?? -1, error: 'no such method' }, ime);
  r.relay.message({ t: 'rvResult', req: a?.req ?? -1, value: { ok: true } }, ime);
  r.relay.message({ t: 'rvResult', req: c?.req ?? -1 }, ime);
  assert.deepEqual(user.replies, [[8, null, 'no such method'], [7, { ok: true }]]);
  assert.equal(await fromPage, undefined);
  await fromMedia;
  // 同一个请求号再回一次、别的进程冒充提供方回：都不算
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 9, name: 'keyboard', method: 'insert', args: [] }, user);
  const again = ime.invokes().at(-1);
  r.relay.message({ t: 'rvResult', req: a?.req ?? -1, value: 'twice' }, ime);
  r.relay.message({ t: 'rvResult', req: again?.req ?? -1, value: 'forged' }, user);
  assert.equal(user.replies.length, 2);
  r.relay.message({ t: 'rvResult', req: again?.req ?? -1, value: 'real' }, ime);
  assert.deepEqual(user.replies.at(-1), [9, 'real']);
  // 发调用的组件不在发消息的进程里：不转，按失败回
  r.relay.message({ t: 'rvCall', component: 'a.ime', req: 10, name: 'keyboard', method: 'insert', args: [] }, user);
  assert.deepEqual(user.replies.at(-1), [10, null, '参数无效']);
  // 参数不是数组、方法名不是字符串(进程消息不可信)
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 11, name: 'keyboard', method: 'insert', args: 'x' as unknown as unknown[] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 12, name: 'keyboard', method: 5 as unknown as string, args: [] }, user);
  assert.deepEqual(user.replies.slice(-2), [[11, null, '参数无效'], [12, null, '参数无效']]);
  assert.equal(ime.invokes().length, 5);
});

test('超时：15 秒没回的调用按失败回，之后才到的结果不算；按时回了的不超时', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', {});
  assert.equal(CALL_MS, 15_000);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', method: 'slow', args: [] }, user);
  const fromPage = r.fire(IPC.relayCall, SHELL, 'keyboard', 'slow', [], true) as Promise<unknown>;
  const rejected = assert.rejects(fromPage, /调用 keyboard\.slow 超时/);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 2, name: 'keyboard', method: 'quick', args: [] }, user);
  const [slow, , quick] = ime.invokes();
  t.mock.timers.tick(CALL_MS - 1);
  r.relay.message({ t: 'rvResult', req: quick?.req ?? -1, value: 'done' }, ime);
  assert.deepEqual(user.replies, [[2, 'done']]);
  t.mock.timers.tick(1);
  assert.deepEqual(user.replies, [[2, 'done'], [1, null, '调用 keyboard.slow 超时']]);
  await rejected;
  // 超时之后才到的结果、过了很久：都不回
  r.relay.message({ t: 'rvResult', req: slow?.req ?? -1, value: 'late' }, ime);
  t.mock.timers.tick(CALL_MS * 4);
  assert.equal(user.replies.length, 2);
});

test('参数过大：存成 JSON 超过 64 KB 的调用不转给提供方，带 req 的按失败回，并写警告(同一个调用方 10 秒一次)', async t => {
  // 未超限的调用无人响应：避免其超时计时阻塞测试
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', {});
  assert.equal(ARGS_MAX, 64 * 1024);
  // ["…"] 一共 ARGS_MAX 字节：刚好不超过
  const fits = 'x'.repeat(ARGS_MAX - 4);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', method: 'insert', args: [fits] }, user);
  assert.equal(ime.invokes().length, 1);
  // 多一个字节；按字节算，不按字符数
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 2, name: 'keyboard', method: 'insert', args: [`${fits}x`] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 3, name: 'keyboard', method: 'insert', args: ['字'.repeat(ARGS_MAX / 3)] }, user);
  // 不等结果的、二进制缓冲、类型数组(按字节数，不按元素个数)
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'insert', args: [`${fits}x`] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 4, name: 'keyboard', method: 'insert', args: [new ArrayBuffer(ARGS_MAX)] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 5, name: 'keyboard', method: 'insert', args: [new Uint32Array(ARGS_MAX / 4)] }, user);
  assert.equal(ime.invokes().length, 1);
  assert.deepEqual(user.replies, [2, 3, 4, 5].map(req => [req, null, '参数超过 64 KB']));
  assert.deepEqual(r.logs, ['warn a.user: call to keyboard refused: arguments are over 64 KB']);
  // 页面发的同样拒绝
  await assert.rejects(r.fire(IPC.relayCall, SHELL, 'keyboard', 'insert', [`${fits}x`], true) as Promise<unknown>, /参数超过 64 KB/);
  assert.equal(r.fire(IPC.relayCall, SHELL, 'keyboard', 'insert', [`${fits}x`], false), undefined);
  assert.deepEqual(r.logs.slice(1), ['warn a.shell: call to keyboard refused: arguments are over 64 KB']);
  // 10 秒后同一个调用方再超：再写一行
  r.clock.now += 9_999;
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'insert', args: [`${fits}x`] }, user);
  assert.equal(r.logs.length, 2);
  r.clock.now += 1;
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'insert', args: [`${fits}x`] }, user);
  assert.equal(r.logs.length, 3);
  // BigInt 按十进制数字算大小；类型数组按字节数算：未超限的照常转发
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'insert', args: [123n] }, user);
  assert.deepEqual(ime.invokes().at(-1)?.args, [123n]);
  const bytes = new Uint8Array(ARGS_MAX - 8);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'insert', args: [bytes] }, user);
  assert.equal(ime.invokes().at(-1)?.args[0], bytes);
  assert.equal(ime.invokes().length, 3);
});

test('参数里有普通数据以外的值(Map、Set、Error、正则、循环引用，单独的或嵌在对象里的)：算不出大小，不转给提供方', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', {});
  const big = 'x'.repeat(8 * 1024 * 1024);
  const loop: unknown[] = [];
  loop.push(loop);
  const cases: unknown[][] = [
    [new Map([[1, big]])],
    [new Set([big])],
    [Object.assign(new Error('e'), { pad: big })],
    [/x/],
    [{ kind: 'text', text: 'a', pad: new Map([[1, big]]) }],
    [[{ deep: [new Set()] }]],
    loop,
  ];
  cases.forEach((args, i) => r.relay.message({ t: 'rvCall', component: 'a.user', req: i + 1, name: 'keyboard', method: 'act', args }, user));
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [new Map()] }, user);
  assert.deepEqual(ime.invokes(), []);
  assert.deepEqual(user.replies, cases.map((_args, i) => [i + 1, null, '参数里有普通数据以外的值']));
  assert.deepEqual(r.logs, ['warn a.user: call to keyboard refused: arguments hold something other than plain data']);
  // 页面发的同样拒绝
  await assert.rejects(r.fire(IPC.relayCall, SHELL, 'keyboard', 'act', [new Map([[1, big]])], true) as Promise<unknown>, /普通数据以外/);
  assert.equal(r.fire(IPC.relayCall, SHELL, 'keyboard', 'act', [{ kind: 'text', text: 'a', pad: new Set([big]) }], false), undefined);
  assert.deepEqual(ime.invokes(), []);
  // 普通对象、没有原型的对象、数组、null、日期(存成字符串)照转
  const plain = [{ a: [1, 'x', null, true] }, Object.assign(Object.create(null) as object, { b: 2 }), new Date(0)];
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: plain }, user);
  assert.equal(ime.invokes().length, 1);
  assert.equal(ime.invokes()[0]?.args, plain);
});

test('方法名：只收字母、数字、下划线、$ 组成、不以数字开头、最长 64 个字符的；别的不转给提供方，带 req 的按失败回，并写警告(同一个调用方 10 秒一次)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', {});
  const bad = ['', '1st', 'a b', 'a.b', 'act\n12:00:00 [E] a.ime forged', 'x'.repeat(65), 'x'.repeat(8 * 1024 * 1024), '方法'];
  bad.forEach((method, i) => r.relay.message({ t: 'rvCall', component: 'a.user', req: i + 1, name: 'keyboard', method, args: [] }, user));
  for (const method of bad) r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method, args: [] }, user);
  assert.deepEqual(ime.invokes(), []);
  assert.deepEqual(user.replies, bad.map((_m, i) => [i + 1, null, '参数无效']));
  assert.deepEqual(r.logs, ['warn a.user: call to keyboard refused: bad method name']);
  // 页面发的同样拒绝；日志里没有方法名
  await assert.rejects(r.fire(IPC.relayCall, SHELL, 'keyboard', 'x'.repeat(1_000_000), [], true) as Promise<unknown>, /参数无效/);
  for (let i = 0; i < 100; i++) assert.equal(r.fire(IPC.relayCall, SHELL, 'keyboard', `no such ${i}`, [], false), undefined);
  assert.deepEqual(r.logs.slice(1), ['warn a.shell: call to keyboard refused: bad method name']);
  assert.deepEqual(ime.invokes(), []);
  // 合格的照转
  const good = ['act', '_a', '$', 'a1_$', 'x'.repeat(64)];
  for (const method of good) r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method, args: [] }, user);
  assert.deepEqual(ime.invokes().map(m => m.method), good);
});

test('提供方进程退出：状态变 null 并通知订阅方，等它回结果的调用按失败回；它的订阅也清掉；重新登记后照常', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const clock = fakeHost('a.clock');
  const user = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', { text: 'a' });
  serve(r, clock, 'a.clock', 'clock', '12:00');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  r.relay.message({ t: 'rvUse', name: 'clock', on: true }, user);
  r.relay.message({ t: 'rvUse', name: 'clock', on: true }, ime);
  r.fire(IPC.relayUse, SHELL, 'keyboard', true);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', method: 'slow', args: [] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 2, name: 'clock', method: 'slow', args: [] }, user);
  const fromPage = r.fire(IPC.relayCall, SHELL, 'keyboard', 'slow', [], true) as Promise<unknown>;
  const rejected = assert.rejects(fromPage, /提供 keyboard 的组件已停止/);
  r.relay.hostGone(ime);
  // keyboard：状态变 null，发给订阅的进程和页面；等待中的两个调用按失败返回。clock 不受影响
  assert.equal(r.relay.state('keyboard'), null);
  assert.deepEqual(user.states('keyboard'), [{ text: 'a' }, null]);
  assert.deepEqual(r.pageStates, [[SHELL, 'keyboard', { text: 'a' }], [SHELL, 'keyboard', null]]);
  assert.deepEqual(user.replies, [[1, null, '提供 keyboard 的组件已停止']]);
  await rejected;
  assert.deepEqual(r.relay.state('clock'), '12:00');
  // 此后的调用：带 req 的按失败返回，不带的予以丢弃
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 3, name: 'keyboard', method: 'act', args: [] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [] }, user);
  assert.deepEqual(user.replies.at(-1), [3, null, '没有提供 keyboard 的组件']);
  // 退出的进程订阅过 clock：不给它发
  const before = ime.posted.length;
  r.relay.message({ t: 'rvState', component: 'a.clock', name: 'clock', state: '12:01' }, clock);
  assert.equal(ime.posted.length, before);
  assert.deepEqual(user.states('clock'), ['12:00', '12:01']);
  // 失败回过的调用到了超时时间不回第二次；clock 的调用仍在等待
  t.mock.timers.tick(CALL_MS);
  assert.deepEqual(user.replies.slice(1), [[3, null, '没有提供 keyboard 的组件'], [2, null, '调用 clock.slow 超时']]);
  // 进程重启后重新登记、发布：订阅方收到新状态，调用到新的登记
  serve(r, ime, 'a.ime', 'keyboard', { text: '' });
  assert.deepEqual(user.states('keyboard').at(-1), { text: '' });
  assert.deepEqual(r.pageStates.at(-1), [SHELL, 'keyboard', { text: '' }]);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: ['again'] }, user);
  assert.deepEqual(ime.invokes().at(-1)?.args, ['again']);
});

test('不等结果的调用：交给核心即结束，按发出先后送达提供方，不占请求号、不超时；与等结果的调用交替发送时仍保持顺序', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', {});
  for (let i = 0; i < 20; i++) {
    if (i % 5 === 0) r.relay.message({ t: 'rvCall', component: 'a.user', req: 100 + i, name: 'keyboard', method: 'act', args: [i] }, user);
    else if (i % 2) r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [i] }, user);
    else assert.equal(r.fire(IPC.relayCall, SHELL, 'keyboard', 'act', [i], false), undefined);
  }
  const got = ime.invokes();
  assert.deepEqual(got.map(m => m.args[0]), Array.from({ length: 20 }, (_, i) => i));
  // 不等结果的不带 req，等结果的各有一个
  assert.deepEqual(got.map(m => m.req !== undefined), Array.from({ length: 20 }, (_, i) => i % 5 === 0));
  assert.ok(got.every(m => m.req !== undefined || !('req' in m)));
  // 过了超时时间：只有等结果的四个按超时回
  t.mock.timers.tick(CALL_MS);
  assert.deepEqual(user.replies.map(x => x[0]), [100, 105, 110, 115]);
  // 无提供方时：不等结果的予以丢弃，不作任何返回
  r.relay.hostGone(ime);
  const before = user.replies.length;
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [0] }, user);
  assert.equal(r.fire(IPC.relayCall, SHELL, 'keyboard', 'act', [0], false), undefined);
  assert.equal(user.replies.length, before);
});

test('面板页面发的调用：调用者附带面板 id 和 panel；无权访问的服务名在此之前即被拒绝', async () => {
  const r = rig();
  const PANEL = 7;
  r.senders.addPanel(PANEL, 'a.kb', ['a.kb', 'a.side'], ['keyboard']);
  const ime = fakeHost('a.ime');
  serve(r, ime, 'a.ime', 'keyboard', { text: '' });
  // 订阅：当前状态发给这一页
  await r.fire(IPC.relayUse, PANEL, 'keyboard', true);
  assert.deepEqual(r.pageStates, [[PANEL, 'keyboard', { text: '' }]]);
  // 不等结果和等结果的调用
  assert.equal(r.fire(IPC.relayCall, PANEL, 'keyboard', 'act', [{ kind: 'send' }], false), undefined);
  const waited = r.fire(IPC.relayCall, PANEL, 'keyboard', 'insert', ['hi'], true) as Promise<unknown>;
  const [told, asked] = ime.invokes();
  assert.deepEqual(told, { t: 'rvInvoke', name: 'keyboard', component: 'a.ime', method: 'act', args: [{ kind: 'send' }], caller: { component: 'a.kb', where: 'panel' } });
  assert.deepEqual(asked?.caller, { component: 'a.kb', where: 'panel' });
  r.relay.message({ t: 'rvResult', req: asked?.req ?? -1, value: 2 }, ime);
  assert.equal(await waited, 2);
  // 这一页的组件没写的名字
  assert.throws(() => r.fire(IPC.relayCall, PANEL, 'clock', 'now', [], false), /不允许调用/);
  assert.throws(() => r.fire(IPC.relayUse, PANEL, 'clock', true), /不允许调用/);
  // 面板计划变更、无权访问后：此后的状态不再发给它
  r.senders.addPanel(PANEL, 'a.kb', ['a.kb'], []);
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { text: 'x' } }, ime);
  assert.equal(r.pageStates.length, 1);
});

test('画布页面发的调用：调用者附带打开它的组件 id 和 canvas，仅接受主进程组件调用的提供方可识别其不是；无权访问的服务名在此之前即被拒绝', async () => {
  const r = rig();
  const SHEET = 8;
  r.senders.addCanvas(SHEET, 'a.snap', ['clock']);
  const clock = fakeHost('a.clock');
  serve(r, clock, 'a.clock', 'clock', { now: 1 });
  await r.fire(IPC.relayUse, SHEET, 'clock', true);
  assert.deepEqual(r.pageStates, [[SHEET, 'clock', { now: 1 }]]);
  assert.equal(r.fire(IPC.relayCall, SHEET, 'clock', 'tick', [1], false), undefined);
  const waited = r.fire(IPC.relayCall, SHEET, 'clock', 'now', [], true) as Promise<unknown>;
  const [told, asked] = clock.invokes();
  assert.deepEqual(told, { t: 'rvInvoke', name: 'clock', component: 'a.clock', method: 'tick', args: [1], caller: { component: 'a.snap', where: 'canvas' } });
  assert.deepEqual(asked?.caller, { component: 'a.snap', where: 'canvas' });
  r.relay.message({ t: 'rvResult', req: asked?.req ?? -1, value: 9 }, clock);
  assert.equal(await waited, 9);
  // 提供方按 where 是不是 process 认主进程组件：画布页面不算，哪怕组件 id 对得上
  assert.deepEqual([fromProcess({ component: 'a.snap', where: 'canvas' }), fromProcess({ component: 'a.snap', where: 'process' })], [false, true]);
  // 这个组件没写的名字
  assert.throws(() => r.fire(IPC.relayCall, SHEET, 'keyboard', 'act', [], false), /不允许调用/);
  assert.throws(() => r.fire(IPC.relayUse, SHEET, 'keyboard', true), /不允许调用/);
});

test('核心代页面发出的调用(tell)：不等结果，附带给定的调用者；无提供方时丢弃，方法名和参数仍予检查', () => {
  const r = rig();
  const caller = { component: 'a.clock', where: 'panel' as const };
  // 无提供方：予以丢弃，不报错
  r.relay.tell('panels', 'open', ['a.clock', false], caller);
  r.provides['a.vr'] = ['panels'];
  r.order.push('a.vr');
  const vr = fakeHost('a.vr');
  serve(r, vr, 'a.vr', 'panels', {});
  r.relay.tell('panels', 'open', ['a.clock', false], caller);
  assert.deepEqual(vr.invokes(), [{ t: 'rvInvoke', name: 'panels', component: 'a.vr', method: 'open', args: ['a.clock', false], caller }]);
  r.relay.tell('panels', 'bad name', [], caller);
  r.relay.tell('panels', 'open', [new Map()], caller);
  assert.equal(vr.invokes().length, 1);
  assert.deepEqual(r.logs.filter(l => l.startsWith('warn a.clock:')), [
    'warn a.clock: call to panels refused: bad method name',
    'warn a.clock: call to panels refused: arguments hold something other than plain data',
  ]);
});

test('全部提供方：订阅时发送当前名单(按组件顺序，附各自状态)；登记、撤销、顺序变化、组件停用、任一方发布状态时均重发，无变化不重发；退订后不再收到', () => {
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const single = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, single);
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, user);
  assert.deepEqual(lists(user, 'keyboard'), [[]]);
  serve(r, b, 'b.ime', 'keyboard', { n: 2 });
  serve(r, a, 'a.ime', 'keyboard', { n: 1 });
  assert.deepEqual(lists(user, 'keyboard').slice(1), [
    [{ component: 'b.ime', state: null }],
    [{ component: 'b.ime', state: { n: 2 } }],
    [{ component: 'a.ime', state: null }, { component: 'b.ime', state: { n: 2 } }],
    [{ component: 'a.ime', state: { n: 1 } }, { component: 'b.ime', state: { n: 2 } }],
  ]);
  // 没变化的 sync 不重发
  r.relay.sync();
  assert.equal(lists(user, 'keyboard').length, 5);
  // 顺序换了
  r.order.splice(0, 2, 'b.ime', 'a.ime');
  r.relay.sync();
  assert.deepEqual(lists(user, 'keyboard').at(-1), [{ component: 'b.ime', state: { n: 2 } }, { component: 'a.ime', state: { n: 1 } }]);
  // 组件关了：登记还在，名单里没有它
  r.order.splice(r.order.indexOf('a.ime'), 1);
  r.relay.sync();
  assert.deepEqual(lists(user, 'keyboard').at(-1), [{ component: 'b.ime', state: { n: 2 } }]);
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { n: 9 } }, a);
  assert.equal(lists(user, 'keyboard').length, 7);
  // 撤掉登记
  r.relay.message({ t: 'rvClose', component: 'b.ime', name: 'keyboard' }, b);
  assert.deepEqual(lists(user, 'keyboard').at(-1), []);
  // 退订后收不到；只订阅了生效的那个的进程一份名单都收不到
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: false }, user);
  serve(r, b, 'b.ime', 'keyboard', 3);
  assert.equal(lists(user, 'keyboard').length, 8);
  assert.deepEqual(lists(single, 'keyboard'), []);
  // 后订阅者在订阅时获得当前名单
  const late = fakeHost('a.user');
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, late);
  assert.deepEqual(lists(late, 'keyboard'), [[{ component: 'b.ime', state: 3 }]]);
});

test('连着发布：提供方每发布一次，订阅全部提供方的进程收到一份名单、订阅状态的进程和页面收到一份状态，先后不变；内容和上一次一样的也各发一份', () => {
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const all = fakeHost('a.user');
  const single = fakeHost('a.user');
  serve(r, a, 'a.ime', 'keyboard', { seq: 0 });
  serve(r, b, 'b.ime', 'keyboard', { n: 0 });
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, all);
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, single);
  r.fire(IPC.relayUse, SHELL, 'keyboard', true);
  const at = { lists: lists(all, 'keyboard').length, states: single.states('keyboard').length, pages: r.pageStates.length };
  // 生效的提供者连续发布八次，第三次内容与第二次相同
  const seqs = [1, 2, 2, 3, 4, 5, 6, 7];
  for (const seq of seqs) r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { seq } }, a);
  assert.deepEqual(lists(all, 'keyboard').slice(at.lists), seqs.map(seq => [{ component: 'a.ime', state: { seq } }, { component: 'b.ime', state: { n: 0 } }]));
  assert.deepEqual(single.states('keyboard').slice(at.states), seqs.map(seq => ({ seq })));
  assert.deepEqual(r.pageStates.slice(at.pages), seqs.map(seq => [SHELL, 'keyboard', { seq }]));
  // 排在后面的提供者连续发布三次：每次发送一份名单，并重新附带生效提供者的状态；仅订阅状态的进程和页面不收到
  at.lists = lists(all, 'keyboard').length;
  for (const n of [1, 2, 3]) r.relay.message({ t: 'rvState', component: 'b.ime', name: 'keyboard', state: { n } }, b);
  assert.deepEqual(lists(all, 'keyboard').slice(at.lists), [1, 2, 3].map(n => [{ component: 'a.ime', state: { seq: 7 } }, { component: 'b.ime', state: { n } }]));
  assert.deepEqual([single.states('keyboard').length, r.pageStates.length], [at.states + seqs.length, at.pages + seqs.length]);
});

test('生效信号：有进程订阅全部提供方不影响生效的登记——排在后面的仍待命，未指定提供方的调用和状态仍以排在最前者为准', () => {
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const other = fakeHost('a.user');
  serve(r, a, 'a.ime', 'keyboard', 1);
  serve(r, b, 'b.ime', 'keyboard', 2);
  assert.deepEqual([a.actives(), b.actives()], [['keyboard a.ime on'], ['keyboard b.ime off']]);
  // 一个进程订阅、第二个也订阅：谁都收不到通知
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, user);
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, other);
  assert.deepEqual([a.actives().length, b.actives().length], [1, 1]);
  // 订阅期间撤销后重新登记：排在后面的仍为待命
  r.relay.message({ t: 'rvClose', component: 'b.ime', name: 'keyboard' }, b);
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  r.relay.message({ t: 'rvState', component: 'b.ime', name: 'keyboard', state: 2 }, b);
  assert.deepEqual(b.actives().slice(1), ['keyboard b.ime off']);
  // 没指定提供方的调用只交给排最前的，状态也是它的
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [] }, user);
  assert.deepEqual([a.invokes().length, b.invokes().length, r.relay.state('keyboard')], [1, 0, 1]);
  // 退订、订阅的进程退出：不带来通知
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: false }, user);
  r.relay.hostGone(other);
  assert.deepEqual([a.actives().length, b.actives().length], [1, 2]);
  // 排在最前者停用：后一个提供者才生效
  r.order.splice(r.order.indexOf('a.ime'), 1);
  r.relay.sync();
  assert.deepEqual([a.actives().slice(1), b.actives().slice(2)], [['keyboard a.ime off'], ['keyboard b.ime on']]);
});

test('指定提供方的调用：交给所指定组件的登记，结果返回发起方；发起进程自身订阅全部提供方时方可送达排在后面的提供方，未订阅的仅能送达生效者；未登记、已停用、已撤销的按失败返回', () => {
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const other = fakeHost('a.user');
  const caller = { component: 'a.user', where: 'process' };
  serve(r, a, 'a.ime', 'keyboard', 1);
  serve(r, b, 'b.ime', 'keyboard', 2);
  // 无人订阅全部提供方时：无法送达排在后面的提供方，生效者无论是否指定均可送达
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', to: 'b.ime', method: 'send', args: [1] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', to: 'a.ime', method: 'send', args: [1] }, user);
  assert.deepEqual(user.replies, [[1, null, '没有提供 keyboard 的组件']]);
  assert.deepEqual([a.invokes().length, b.invokes().length], [1, 0]);
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, user);
  // 其他进程未订阅：其调用仍无法送达排在后面的提供方
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', to: 'b.ime', method: 'send', args: [1] }, other);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', to: 'b.ime', method: 'send', args: [1] }, other);
  assert.deepEqual([other.replies, b.invokes().length], [[[1, null, '没有提供 keyboard 的组件']], 0]);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 2, name: 'keyboard', to: 'b.ime', method: 'send', args: ['x'] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', to: 'b.ime', method: 'clear', args: [] }, user);
  const [sent, cleared] = b.invokes();
  assert.deepEqual(sent, { t: 'rvInvoke', name: 'keyboard', component: 'b.ime', method: 'send', args: ['x'], caller, req: sent?.req });
  assert.deepEqual(cleared, { t: 'rvInvoke', name: 'keyboard', component: 'b.ime', method: 'clear', args: [], caller });
  assert.equal(a.invokes().length, 1);
  r.relay.message({ t: 'rvResult', req: sent?.req ?? -1, value: ['ok'] }, b);
  assert.deepEqual(user.replies.slice(1), [[2, ['ok']]]);
  // to 不是字符串、组件没登记这个名字
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 3, name: 'keyboard', to: 5 as never, method: 'send', args: [] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 4, name: 'keyboard', to: 'a.clock', method: 'send', args: [] }, user);
  assert.deepEqual(user.replies.slice(2), [[3, null, '参数无效'], [4, null, '没有提供 keyboard 的组件']]);
  // 等待结果期间提供方撤销登记：按失败返回
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 5, name: 'keyboard', to: 'b.ime', method: 'send', args: [] }, user);
  r.relay.message({ t: 'rvClose', component: 'b.ime', name: 'keyboard' }, b);
  assert.deepEqual(user.replies.slice(4), [[5, null, '提供 keyboard 的组件已停止']]);
  // 组件关了：登记还在也到不了
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  r.order.splice(r.order.indexOf('b.ime'), 1);
  r.relay.sync();
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 6, name: 'keyboard', to: 'b.ime', method: 'send', args: [] }, user);
  assert.deepEqual(user.replies.slice(5), [[6, null, '没有提供 keyboard 的组件']]);
  assert.equal(b.invokes().length, 3);
});

test('全部提供方的名单：未发布或发布 undefined 的状态均为 null；未撤销即重新登记时状态从 null 开始，名单重发一次', () => {
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const single = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, single);
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, user);
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, a);
  serve(r, b, 'b.ime', 'keyboard', undefined);
  const blank = [{ component: 'a.ime', state: null }, { component: 'b.ime', state: null }];
  assert.deepEqual(lists(user, 'keyboard').slice(-2), [blank, blank]);
  // 晚来的订阅拿到的也是 null
  const late = fakeHost('a.user');
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, late);
  assert.deepEqual(lists(late, 'keyboard'), [blank]);
  // 生效者发布 undefined：仅订阅生效提供者的一方收到 null
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: undefined }, a);
  assert.deepEqual(single.seen('keyboard'), [[null, null], [null, 'a.ime'], [null, 'a.ime']]);
  // 发布过状态的提供方没撤就再登记：名单重发一次，它的状态回到 null
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: { n: 1 } }, a);
  r.relay.message({ t: 'rvState', component: 'b.ime', name: 'keyboard', state: { live: true } }, b);
  let at = lists(user, 'keyboard').length;
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  assert.deepEqual(lists(user, 'keyboard').slice(at), [[{ component: 'a.ime', state: { n: 1 } }, { component: 'b.ime', state: null }]]);
  // 生效的那个再登记：名单重发一次，只用生效的那个的订阅方收到 null
  at = lists(user, 'keyboard').length;
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, a);
  assert.deepEqual(lists(user, 'keyboard').slice(at), [blank]);
  assert.deepEqual(single.seen('keyboard').slice(-2), [[{ n: 1 }, 'a.ime'], [null, 'a.ime']]);
  // 撤掉之后的登记也只发一次
  r.relay.message({ t: 'rvClose', component: 'b.ime', name: 'keyboard' }, b);
  at = lists(user, 'keyboard').length;
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  assert.deepEqual(lists(user, 'keyboard').slice(at), [blank]);
});

test('等多久：调用写的 wait 夹在 15 秒到 60 秒之间；不写、不是有限的正数时 15 秒', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', {});
  assert.deepEqual([CALL_MS, CALL_MAX_MS], [15_000, 60_000]);
  const waits: unknown[] = [45_000, 1_000, 600_000, Number.NaN, Number.POSITIVE_INFINITY, -1, '45000', 0, null];
  waits.forEach((wait, i) => r.relay.message({ t: 'rvCall', component: 'a.user', req: i + 1, name: 'keyboard', method: 'slow', args: [], wait: wait as number }, user));
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 10, name: 'keyboard', method: 'slow', args: [] }, user);
  const timedOut = (): unknown[] => user.replies.map(x => x[0]);
  t.mock.timers.tick(CALL_MS - 1);
  assert.deepEqual(timedOut(), []);
  // 15 秒：比它短的、不合格的、没写的
  t.mock.timers.tick(1);
  assert.deepEqual(timedOut(), [2, 4, 5, 6, 7, 8, 9, 10]);
  // 45 秒：写了 45 秒的
  t.mock.timers.tick(30_000 - 1);
  assert.equal(user.replies.length, 8);
  t.mock.timers.tick(1);
  assert.deepEqual(user.replies.at(-1), [1, null, '调用 keyboard.slow 超时']);
  // 60 秒：写得更长的
  t.mock.timers.tick(15_000 - 1);
  assert.equal(user.replies.length, 9);
  t.mock.timers.tick(1);
  assert.deepEqual(user.replies.at(-1), [3, null, '调用 keyboard.slow 超时']);
  // 等的时间里回了的照常交回
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 11, name: 'keyboard', method: 'slow', args: [], wait: 45_000 }, user);
  t.mock.timers.tick(44_999);
  r.relay.message({ t: 'rvResult', req: ime.invokes().at(-1)?.req ?? -1, value: 'in time' }, ime);
  assert.deepEqual(user.replies.at(-1), [11, 'in time']);
  assert.deepEqual(r.logs, []);
});

test('超时之后才到的结果：不回给发起方，写一行警告(来源是提供方，同一个方法 10 秒一次)；指定提供方的调用一样；提供方进程退出后不再保留记录', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const late = (name: string): string => `result of keyboard.${name} dropped: it arrived after the call timed out`;
  serve(r, a, 'a.ime', 'keyboard', {});
  serve(r, b, 'b.ime', 'keyboard', {});
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', to: 'b.ime', method: 'synthesize', args: ['x'], wait: 45_000 }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 2, name: 'keyboard', to: 'b.ime', method: 'synthesize', args: ['y'], wait: 45_000 }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 3, name: 'keyboard', method: 'slow', args: [] }, user);
  const [first, second] = b.invokes();
  const [slow] = a.invokes();
  t.mock.timers.tick(45_000);
  assert.deepEqual(user.replies, [[3, null, '调用 keyboard.slow 超时'], [1, null, '调用 keyboard.synthesize 超时'], [2, null, '调用 keyboard.synthesize 超时']]);
  assert.deepEqual(r.logs, []);
  // 其他进程以该请求号返回：不计，不记录警告
  r.relay.message({ t: 'rvResult', req: first?.req ?? -1, value: 'forged' }, a);
  assert.deepEqual(r.logs, []);
  // 提供方这时才回：不回给发起方，写一行警告
  r.relay.message({ t: 'rvResult', req: first?.req ?? -1, value: 'late' }, b);
  assert.deepEqual([user.replies.length, r.logs], [3, [`warn b.ime: ${late('synthesize')}`]]);
  // 同一提供方的同一方法 10 秒内再次出现时不记录；其他提供方、其他方法分别记录
  r.relay.message({ t: 'rvResult', req: second?.req ?? -1, error: 'too late' }, b);
  r.relay.message({ t: 'rvResult', req: slow?.req ?? -1, value: 1 }, a);
  assert.deepEqual([user.replies.length, r.logs.slice(1)], [3, [`warn a.ime: ${late('slow')}`]]);
  // 同一请求号再次返回：已不保留记录，超过 10 秒也不记录
  r.clock.now += 10_000;
  r.relay.message({ t: 'rvResult', req: first?.req ?? -1, value: 'again' }, b);
  assert.equal(r.logs.length, 2);
  // 过了 10 秒又有一次：再写一行
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 4, name: 'keyboard', to: 'b.ime', method: 'synthesize', args: [] }, user);
  t.mock.timers.tick(CALL_MS);
  r.relay.message({ t: 'rvResult', req: b.invokes().at(-1)?.req ?? -1, value: 'late' }, b);
  assert.deepEqual([user.replies.at(-1), r.logs.slice(2)], [[4, null, '调用 keyboard.synthesize 超时'], [`warn b.ime: ${late('synthesize')}`]]);
  // 提供方的进程退出：超时的调用不再保留记录，此后以该请求号返回的不记录警告
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 5, name: 'keyboard', to: 'b.ime', method: 'synthesize', args: [] }, user);
  t.mock.timers.tick(CALL_MS);
  r.clock.now += 10_000;
  r.relay.hostGone(b);
  r.relay.message({ t: 'rvResult', req: b.invokes().at(-1)?.req ?? -1, value: 'late' }, b);
  assert.equal(r.logs.length, 3);
});

test('未完成的调用：最前的提供方变更时仅未指定提供方的按失败返回，指定的照常等待结果；指定的登记被撤销或重新登记、组件停用、进程退出、发起方退订全部提供方时才失败', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const other = fakeHost('a.user');
  const stopped = '提供 keyboard 的组件已停止';
  serve(r, a, 'a.ime', 'keyboard', 1);
  serve(r, b, 'b.ime', 'keyboard', 2);
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, user);
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, other);
  // user 发一次等结果的调用；to 没写时不指定提供方
  const call = (req: number, to?: string): void => {
    r.relay.message({ t: 'rvCall', component: 'a.user', req, name: 'keyboard', method: 'slow', args: [], ...(to === undefined ? {} : { to }) }, user);
  };
  call(1, 'b.ime');
  call(2);
  // 顺序变化，b.ime 居首：仅未指定提供方的调用失败
  r.order.splice(0, 2, 'b.ime', 'a.ime');
  r.relay.sync();
  assert.deepEqual(user.replies, [[2, null, stopped]]);
  // 顺序恢复；排在最前者撤销后重新登记、停用后重新启用：指定给 b.ime 的调用仍在等待
  r.order.splice(0, 2, 'a.ime', 'b.ime');
  r.relay.sync();
  r.relay.message({ t: 'rvClose', component: 'a.ime', name: 'keyboard' }, a);
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, a);
  r.order.splice(r.order.indexOf('a.ime'), 1);
  r.relay.sync();
  r.order.unshift('a.ime');
  r.relay.sync();
  assert.equal(user.replies.length, 1);
  r.relay.message({ t: 'rvResult', req: b.invokes()[0]?.req ?? -1, value: 'b done' }, b);
  assert.deepEqual(user.replies.slice(1), [[1, 'b done']]);
  // 指定的那个登记撤掉
  call(3, 'b.ime');
  r.relay.message({ t: 'rvClose', component: 'b.ime', name: 'keyboard' }, b);
  // 没撤就再登记
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  call(4, 'b.ime');
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  // 它的组件关了(登记还在)
  call(5, 'b.ime');
  r.order.splice(r.order.indexOf('b.ime'), 1);
  r.relay.sync();
  r.order.push('b.ime');
  r.relay.sync();
  // 它的进程退出
  call(6, 'b.ime');
  r.relay.hostGone(b);
  assert.deepEqual(user.replies.slice(2), [3, 4, 5, 6].map(req => [req, null, stopped]));
  // 发起方退订全部提供方(别的进程还订阅着)：它指定了提供方的都失败，没指定的还等着、结果照常回
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  call(7, 'b.ime');
  call(8, 'a.ime');
  call(9);
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: false }, user);
  assert.deepEqual(user.replies.slice(6), [7, 8].map(req => [req, null, '没有订阅 keyboard 的全部提供方']));
  r.relay.message({ t: 'rvResult', req: a.invokes().at(-1)?.req ?? -1, value: 'a done' }, a);
  assert.deepEqual(user.replies.slice(8), [[9, 'a done']]);
  assert.deepEqual(other.replies, []);
});

test('发起调用的进程退出：清除其未完成的调用，此后提供方的返回和超时均不再发给它，也不记录警告；其他进程的调用不受影响', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user');
  const other = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', {});
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', method: 'slow', args: [] }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 2, name: 'keyboard', to: 'a.ime', method: 'slow', args: [], wait: 45_000 }, user);
  r.relay.message({ t: 'rvCall', component: 'a.user', req: 1, name: 'keyboard', method: 'slow', args: [] }, other);
  const [one, , three] = ime.invokes();
  r.relay.hostGone(user);
  // 进程重启后请求号重新编号：此前的结果返回时会匹配错误，因此均不返回
  r.relay.message({ t: 'rvResult', req: one?.req ?? -1, value: 'stale' }, ime);
  r.relay.message({ t: 'rvResult', req: three?.req ?? -1, value: 'ok' }, ime);
  t.mock.timers.tick(CALL_MAX_MS);
  assert.deepEqual([user.replies, other.replies, r.logs], [[], [[1, 'ok']], []]);
});

test('生效的提供方是谁：和状态一起发给订阅的进程和页面；提供方换了、没了时状态一样也发；同一个提供方再发布不变', () => {
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  r.fire(IPC.relayUse, SHELL, 'keyboard', true);
  assert.deepEqual(user.seen('keyboard'), [[null, null]]);
  // 排在后面的登记了、排最前的没登记：没有生效的提供方，不发
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  assert.equal(user.seen('keyboard').length, 1);
  // 排最前的登记上、还没发布：提供方有了，状态还是 null
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, a);
  assert.deepEqual(user.seen('keyboard').slice(1), [[null, 'a.ime']]);
  // 它发布、再发布一次：提供方不变
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: {} }, a);
  r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: {} }, a);
  assert.deepEqual(user.seen('keyboard').slice(2), [[{}, 'a.ime'], [{}, 'a.ime']]);
  // 其停用：后一个提供者(未发布过)接替生效；后者撤销登记：状态均为 null，因提供方变化仍予发送
  r.order.splice(r.order.indexOf('a.ime'), 1);
  r.relay.sync();
  r.relay.message({ t: 'rvClose', component: 'b.ime', name: 'keyboard' }, b);
  assert.deepEqual(user.seen('keyboard').slice(4), [[null, 'b.ime'], [null, null]]);
  // 重新启用：登记仍在，附带其最近发布的状态
  r.order.unshift('a.ime');
  r.relay.sync();
  assert.deepEqual(user.seen('keyboard').slice(6), [[{}, 'a.ime']]);
  // 页面收到相同的序列；后订阅的进程和页面在订阅时获得当前状态
  assert.deepEqual(r.pageStates.map(([, , s]) => s), user.states('keyboard'));
  assert.deepEqual(r.pageWho, [null, 'a.ime', 'a.ime', 'a.ime', 'b.ime', null, 'a.ime']);
  const late = fakeHost('a.user');
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, late);
  r.fire(IPC.relayUse, MEDIA, 'keyboard', true);
  assert.deepEqual([late.seen('keyboard'), r.pageStates.at(-1), r.pageWho.at(-1)], [[[{}, 'a.ime']], [MEDIA, 'keyboard', {}], 'a.ime']);
});

test('待命：没生效、同名有别的登记在生效、有进程或页面订阅着状态的登记才算；排最前的没登记、只有进程订阅全部提供方时都不算', () => {
  const r = rig();
  r.provides['a.ime'] = ['keyboard', 'clock'];
  r.provides['b.ime'] = ['keyboard', 'clock'];
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const standby = (): [string, string[]][] => [...r.relay.standby()];
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  // 排最前的没登记：后面的登记了也不算
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b);
  assert.deepEqual(standby(), []);
  // 排在最前者完成登记：后一个提供者待命，生效者不计入
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, a);
  assert.deepEqual(standby(), [['b.ime', ['keyboard']]]);
  // 没人订阅状态、只有进程订阅全部提供方：不算
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: false }, user);
  assert.deepEqual(standby(), []);
  r.relay.message({ t: 'rvEvery', name: 'keyboard', on: true }, user);
  assert.deepEqual(standby(), []);
  // 页面订阅着状态也算；页面关了就不算
  r.fire(IPC.relayUse, SHELL, 'keyboard', true);
  assert.deepEqual(standby(), [['b.ime', ['keyboard']]]);
  r.senders.remove(SHELL);
  assert.deepEqual(standby(), []);
  // 一个组件有几个名字待命
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  r.relay.message({ t: 'rvUse', name: 'clock', on: true }, user);
  r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'clock' }, a);
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'clock' }, b);
  assert.deepEqual(standby(), [['b.ime', ['keyboard', 'clock']]]);
  // 待命的组件关了(登记还在)：不算；再打开又算
  r.order.splice(r.order.indexOf('b.ime'), 1);
  r.relay.sync();
  assert.deepEqual(standby(), []);
  r.order.splice(1, 0, 'b.ime');
  r.relay.sync();
  assert.deepEqual(standby(), [['b.ime', ['keyboard', 'clock']]]);
  // 排在最前者停用：后一个提供者生效，已停用者不计为待命
  r.order.splice(r.order.indexOf('a.ime'), 1);
  r.relay.sync();
  assert.deepEqual(standby(), []);
  r.order.unshift('a.ime');
  r.relay.sync();
  // 待命的撤掉一个名字的登记、它的进程退出
  r.relay.message({ t: 'rvClose', component: 'b.ime', name: 'keyboard' }, b);
  assert.deepEqual(standby(), [['b.ime', ['clock']]]);
  r.relay.hostGone(b);
  assert.deepEqual(standby(), []);
  // 生效的那个的进程退出、后面的还登记着：没有谁在提供，不算
  r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'clock' }, b);
  assert.deepEqual(standby(), [['b.ime', ['clock']]]);
  r.relay.hostGone(a);
  assert.deepEqual(standby(), []);
});

test('changed：登记、撤销、进程退出、生效者变化、状态订阅和全部提供方订阅由无到有或由有到无时各调用一次；其他情况不调用', () => {
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const other = fakeHost('a.user');
  // run 期间 changed 被叫的次数
  const during = (run: () => void): number => {
    const before = r.changed();
    run();
    return r.changed() - before;
  };
  const use = (host: FakeHost, on: boolean): number => during(() => r.relay.message({ t: 'rvUse', name: 'keyboard', on }, host));
  const every = (host: FakeHost, on: boolean): number => during(() => r.relay.message({ t: 'rvEvery', name: 'keyboard', on }, host));
  const sync = (): number => during(() => r.relay.sync());
  // 登记(生效的、等着的)各一次；没登记上的不叫
  assert.equal(during(() => r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, a)), 1);
  assert.equal(during(() => r.relay.message({ t: 'rvServe', component: 'b.ime', name: 'keyboard' }, b)), 1);
  assert.equal(during(() => r.relay.message({ t: 'rvServe', component: 'a.user', name: 'keyboard' }, user)), 0);
  // 发布状态、调用、没变化的 sync：不叫
  assert.equal(during(() => r.relay.message({ t: 'rvState', component: 'a.ime', name: 'keyboard', state: 1 }, a)), 0);
  assert.equal(during(() => r.relay.message({ t: 'rvCall', component: 'a.user', name: 'keyboard', method: 'act', args: [] }, user)), 0);
  assert.equal(sync(), 0);
  // 状态的订阅(进程和页面一起算)：从无到有一次，从有到无一次，中间的不叫
  const page = (on: boolean): number => during(() => r.fire(IPC.relayUse, SHELL, 'keyboard', on));
  assert.deepEqual([use(user, true), use(other, true), page(true), use(user, false), use(other, false), page(false)], [1, 0, 0, 0, 0, 1]);
  assert.deepEqual([page(true), page(false)], [1, 1]);
  // 全部提供方的订阅：同样
  assert.deepEqual([every(user, true), every(other, true), every(user, false), every(other, false)], [1, 0, 0, 1]);
  // 顺序换了、生效的换了：一次
  r.order.splice(0, 2, 'b.ime', 'a.ime');
  assert.deepEqual([sync(), sync()], [1, 0]);
  // 待命的登记撤销：调用一次；撤销不存在的登记：不调用；重新登记、未撤销即重新登记：各调用一次
  const close = (): number => during(() => r.relay.message({ t: 'rvClose', component: 'a.ime', name: 'keyboard' }, a));
  assert.deepEqual([close(), close()], [1, 0]);
  assert.equal(during(() => r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, a)), 1);
  assert.equal(during(() => r.relay.message({ t: 'rvServe', component: 'a.ime', name: 'keyboard' }, a)), 1);
  // 待命的组件停用(生效者未变)：调用一次
  r.order.splice(r.order.indexOf('a.ime'), 1);
  assert.deepEqual([sync(), sync()], [1, 0]);
  // 进程退出：有登记或订阅的一次，什么都没有的不叫
  assert.equal(use(user, true), 1);
  assert.deepEqual([during(() => r.relay.hostGone(b)), during(() => r.relay.hostGone(b))], [1, 0]);
  assert.deepEqual([during(() => r.relay.hostGone(user)), during(() => r.relay.hostGone(other))], [1, 0]);
});

test('changed：订阅状态的页面关闭、页面无权访问该服务名，订阅由有到无时各调用一次，恢复可访问后由无到有也调用一次；仍有其他订阅时不调用', () => {
  const r = rig();
  const a = fakeHost('a.ime');
  const b = fakeHost('b.ime');
  const user = fakeHost('a.user');
  const during = (run: () => void): number => {
    const before = r.changed();
    run();
    return r.changed() - before;
  };
  const standby = (): [string, string[]][] => [...r.relay.standby()];
  serve(r, a, 'a.ime', 'keyboard', 1);
  serve(r, b, 'b.ime', 'keyboard', 2);
  // 面板页面关了：待命的没了，叫一次；再叫一遍不重复
  assert.equal(during(() => r.fire(IPC.relayUse, SHELL, 'keyboard', true)), 1);
  assert.deepEqual(standby(), [['b.ime', ['keyboard']]]);
  r.senders.remove(SHELL);
  assert.deepEqual([during(() => r.relay.pagesChanged()), during(() => r.relay.pagesChanged())], [1, 0]);
  assert.deepEqual(standby(), []);
  // 媒体页面换了加载列表、无权访问该服务名：在组件变更时的 sync 中调用
  assert.equal(during(() => r.fire(IPC.relayUse, MEDIA, 'keyboard', true)), 1);
  r.senders.loadMedia(['a.asr'], ['clock']);
  assert.deepEqual([during(() => r.relay.sync()), during(() => r.relay.sync())], [1, 0]);
  assert.deepEqual(standby(), []);
  // 恢复可访问后：该页面的订阅保留并继续计入
  r.senders.loadMedia(['a.asr'], ['keyboard', 'clock']);
  assert.deepEqual([during(() => r.relay.sync()), during(() => r.relay.sync())], [1, 0]);
  assert.deepEqual(standby(), [['b.ime', ['keyboard']]]);
  // 媒体页面关了：订阅清掉，同一个 id 的页面登记回来也不算
  r.senders.remove(MEDIA);
  assert.deepEqual([during(() => r.relay.pagesChanged()), during(() => r.relay.pagesChanged())], [1, 0]);
  r.senders.add(MEDIA, 'media', ['a.asr'], ['keyboard', 'clock']);
  assert.deepEqual([during(() => r.relay.pagesChanged()), during(() => r.relay.sync())], [0, 0]);
  assert.deepEqual(standby(), []);
  // 还有进程订阅着：页面关了不叫
  r.senders.addPanel(SHELL, 'a.shell', ['a.shell'], ['keyboard']);
  r.relay.message({ t: 'rvUse', name: 'keyboard', on: true }, user);
  assert.equal(during(() => r.fire(IPC.relayUse, SHELL, 'keyboard', true)), 0);
  r.senders.remove(SHELL);
  assert.equal(during(() => r.relay.pagesChanged()), 0);
  assert.deepEqual(standby(), [['b.ime', ['keyboard']]]);
});

test('页面：无权访问某服务名期间不向其发送，订阅保留；恢复可访问后补发遗漏的当前状态，此后的发布继续收到；页面关闭时才清除订阅', () => {
  const r = rig();
  const host = fakeHost('a.clock');
  serve(r, host, 'a.clock', 'clock', 1);
  r.fire(IPC.relayUse, MEDIA, 'clock', true);
  assert.deepEqual(r.pageStates, [[MEDIA, 'clock', 1]]);
  const publish = (state: unknown): void => r.relay.message({ t: 'rvState', component: 'a.clock', name: 'clock', state }, host);
  // 媒体页面的计划里没有 clock 了(页面没重载)：发布的状态不给它
  r.senders.loadMedia([], []);
  r.relay.sync();
  publish(2);
  assert.deepEqual(r.pageStates, [[MEDIA, 'clock', 1]]);
  // 计划恢复原状：该页面未重新订阅，补发遗漏的当前状态，此后的发布仍可收到，均附带生效的提供方
  const back = (): void => {
    r.senders.loadMedia(['a.asr'], ['keyboard', 'clock']);
    r.relay.sync();
  };
  const away = (): void => {
    r.senders.loadMedia([], []);
    r.relay.sync();
  };
  back();
  assert.deepEqual(r.pageStates, [[MEDIA, 'clock', 1], [MEDIA, 'clock', 2]]);
  publish(3);
  assert.deepEqual(r.pageStates.slice(2), [[MEDIA, 'clock', 3]]);
  assert.deepEqual(r.pageWho, ['a.clock', 'a.clock', 'a.clock']);
  // 不可访问期间无遗漏：恢复可访问后不补发
  away();
  back();
  assert.equal(r.pageStates.length, 3);
  // 只发布状态、没有 sync 的来回：够得着之后发布的那一份照样收到，之后的 sync 不重复补
  r.senders.loadMedia(['a.asr'], ['keyboard']);
  publish(4);
  r.senders.loadMedia(['a.asr'], ['keyboard', 'clock']);
  publish(5);
  r.relay.sync();
  assert.deepEqual(r.pageStates.slice(3), [[MEDIA, 'clock', 5]]);
  // 够不着期间提供方的进程退出了：够得着之后补一份，状态和提供方都是 null
  away();
  r.relay.hostGone(host);
  back();
  assert.deepEqual([r.pageStates.slice(4), r.pageWho.slice(4)], [[[MEDIA, 'clock', null]], [null]]);
  serve(r, host, 'a.clock', 'clock', 6);
  assert.deepEqual(r.pageStates.at(-1), [MEDIA, 'clock', 6]);
  // 不可访问期间遗漏了状态，恢复可访问后页面退订再订阅：订阅时发送的即为当前状态，此后不再补发
  away();
  publish(7);
  r.senders.loadMedia(['a.asr'], ['keyboard', 'clock']);
  r.fire(IPC.relayUse, MEDIA, 'clock', false);
  r.fire(IPC.relayUse, MEDIA, 'clock', true);
  const told = r.pageStates.length;
  assert.deepEqual(r.pageStates.at(-1), [MEDIA, 'clock', 7]);
  r.relay.sync();
  assert.equal(r.pageStates.length, told);
  // 页面关了：订阅清掉，同一个 id 的页面登记回来没订阅过，收不到
  r.senders.remove(MEDIA);
  r.relay.pagesChanged();
  r.senders.add(MEDIA, 'media', ['a.asr'], ['keyboard', 'clock']);
  publish(8);
  r.relay.sync();
  assert.equal(r.pageStates.length, told);
});

test('超时的调用最多保留 256 条记录：更早的调用此后即使提供方返回也不记录警告', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const ime = fakeHost('a.ime');
  const user = fakeHost('a.user');
  serve(r, ime, 'a.ime', 'keyboard', {});
  // 方法名各不相同：警告的限频按方法分开算
  for (let i = 0; i < 258; i++) r.relay.message({ t: 'rvCall', component: 'a.user', req: i + 1, name: 'keyboard', method: `m${i}`, args: [] }, user);
  t.mock.timers.tick(CALL_MS);
  assert.equal(user.replies.length, 258);
  const sent = ime.invokes();
  for (const i of [0, 1, 2, 257]) r.relay.message({ t: 'rvResult', req: sent[i]?.req ?? -1, value: i }, ime);
  assert.deepEqual(r.logs, [2, 257].map(i => `warn a.ime: result of keyboard.m${i} dropped: it arrived after the call timed out`));
});
