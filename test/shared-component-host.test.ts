import test, { after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MainContext, VirtualMicService } from '@konkon-lab/foxpanel-sdk';
import type { FromProcess, HostComponent, ToProcess } from '../src/shared/host-protocol.ts';
import type { AppInfo, PanelInfo, VirtualMicState } from '../src/shared/public/main.ts';
import type { Need } from '../src/shared/public/manifest.ts';
import { useFakeKoffi } from './fake-koffi.ts';

// 模拟的 parentPort：记录组件进程发出的消息(与实际一样按结构化克隆传递，无法传递的抛出异常)，每发出一条即通知所有等待中的监听
const posted: FromProcess[] = [];
const waiters = new Set<() => void>();
const port = Object.assign(new EventEmitter(), {
  postMessage(m: FromProcess): void {
    posted.push(structuredClone(m));
    for (const look of [...waiters]) look();
  },
});
(process as unknown as { parentPort: unknown }).parentPort = port;

// 代替 koffi：组件进程关闭句柄时调用 closing，由测试替换；其他原生函数均不应被调用
let closing: (handle: unknown) => void = () => undefined;
useFakeKoffi({
  load: () => ({
    func: proto => (...args) => {
      assert.match(proto, /CloseHandle/);
      closing(args[0]);
      return true;
    },
  }),
});

// 组件进程入口一加载就用 process.parentPort：在假端口装好之后加载
await import('../src/component-host/main.ts');

const send = (data: ToProcess): void => void port.emit('message', { data });

// 等待从第 from 条起第一条符合 match 的消息，返回其位置
function seen(match: (m: FromProcess) => boolean, from: number): Promise<number> {
  return new Promise(resolve => {
    const look = (): void => {
      const at = posted.findIndex((m, i) => i >= from && match(m));
      if (at < 0) return;
      waiters.delete(look);
      resolve(at);
    };
    waiters.add(look);
    look();
  });
}

// 测试用的组件：所有操作写入日志(加载时附带 import 地址中的修改时间)；设置中 listen 为 true 的监听总线的 ch 频道
const PLUGIN = `const stamp = new URL(import.meta.url).searchParams.get('t');
export default {
  name: 'probe',
  apply(ctx) {
    ctx.log('load ' + stamp);
    if (ctx.config.diagnostics) ctx.diagnostics.on((event, ack) => {
      ctx.log(ctx.diagnostics.run + ' ' + event.id);
      ack();
    });
    if (ctx.config.listen !== true) return;
    ctx.bus.on('ch', data => ctx.log('bus ' + data));
  },
};
`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-component-host-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const name of ['a', 'b', 'end']) fs.writeFileSync(path.join(dir, `${name}.mjs`), PLUGIN);

// 一个监听总线的组件：id 为 t.<名字>，入口是临时目录里的 <名字>.mjs
const comp = (name: string, config: Record<string, unknown> = {}, mtime = 1): HostComponent => (
  { id: `t.${name}`, file: path.join(dir, `${name}.mjs`), mtime, requires: {}, config: { listen: true, ...config }, exposed: {} }
);

// 位于列表末尾的组件：每次设置均不同，因此每次都会重载；其加载完成即表示列表中的其他组件已处理完毕
const END = 't.end';
let round = 0;

// 日志消息写成「组件 id 内容」(不含 END 的)
const lines = (list: readonly FromProcess[]): string[] => list.flatMap(m => m.t === 'log' && m.component !== END ? [`${m.component} ${m.text}`] : []);

interface Settled {
  loaded: string[];   // 加载了的组件(不含 END)
  logs: string[];     // 期间的日志行
}

// 发一条带组件列表的消息，等组件进程把列表处理完(排在最后的 END 加载完)，给出这期间进程发的消息
async function exchange(m: Extract<ToProcess, { components: HostComponent[] }>): Promise<FromProcess[]> {
  const from = posted.length;
  send({ ...m, components: [...m.components, { id: END, file: path.join(dir, 'end.mjs'), mtime: 0, requires: {}, config: { round: ++round }, exposed: {} }] });
  const end = await seen(x => x.t === 'loaded' && x.component === END, from);
  return posted.slice(from, end + 1);
}

// 发一条带组件列表的消息并等它处理完；组件都要加载成功
async function settle(m: Extract<ToProcess, { components: HostComponent[] }>): Promise<Settled> {
  const during = await exchange(m);
  const loads = during.filter(x => x.t === 'loaded');
  assert.deepEqual(loads.filter(x => x.error !== undefined), []);
  return { loaded: loads.map(x => x.component).filter(id => id !== END), logs: lines(during) };
}

const apply = (components: HostComponent[]): Promise<Settled> => settle({ t: 'apply', components });

// 全部卸载后按 list 加载
async function start(list: HostComponent[]): Promise<Settled> {
  await apply([]);
  return apply(list);
}

// run 期间(同步)发出的日志行
function logsOf(run: () => void): string[] {
  const from = posted.length;
  run();
  return lines(posted.slice(from));
}

// 进程启动时宿主带来的应用信息
const BOOT_INFO: AppInfo = { version: '1.2.3', packaged: true, locale: 'ja', components: [] };

// 进程启动时宿主带来的面板目录
const panelInfo = (id: string): PanelInfo => ({
  id, name: id, width: 480, height: 200, scale: 1, fps: 30, meters: 0.5, minMeters: 0.1, maxMeters: 2,
  anchor: 'world', spawn: 'front', glance: false, keep: false, pieces: [],
});
const BOOT_PANELS = [panelInfo('a.clock')];

send({ t: 'info', info: BOOT_INFO });
send({ t: 'pnList', panels: BOOT_PANELS });
await settle({ t: 'load', components: [], shared: {}, dataDir: dir, appDir: dir, run: 'test-run' });

test('只有设置变了：重载那一个组件，别的不动；列表顺序换了不重载', async () => {
  await start([comp('a'), comp('b')]);
  const r = await apply([comp('a', { n: 1 }), comp('b')]);
  assert.deepEqual(r.loaded, ['t.a']);
  assert.deepEqual((await apply([comp('b'), comp('a', { n: 1 })])).loaded, []);
});

test('组件收到自己的诊断记录，确认后卸载取消订阅，迟到的消息不再处理', async () => {
  await start([]);
  const at = posted.length;
  await apply([comp('a', { diagnostics: true })]);
  const req = posted.slice(at).find(m => m.t === 'diagnostics');
  assert.ok(req && req.action === 'watch');
  const message: ToProcess = {
    t: 'diagnostic', component: 't.a', token: req.token,
    event: { id: 'one', run: 'test-run', version: '1.0.0', time: 10, type: 'crash', process: 'gpu', reason: 'oom' },
  };
  send(message);
  assert.deepEqual(posted.at(-1), { ...req, action: 'ack', event: 'one' });
  assert.ok(lines(posted.slice(at)).includes('t.a test-run one'));
  await apply([]);
  assert.ok(posted.slice(at).some(m => m.t === 'diagnostics' && m.action === 'stop'));
  const end = posted.length;
  send(message);
  assert.equal(posted.length, end);
});

test('只有入口文件的修改时间变了：重载那一个组件，别的不动', async () => {
  assert.deepEqual((await start([comp('a'), comp('b')])).logs, ['t.a load 1', 't.b load 1']);
  const r = await apply([comp('a'), comp('b', {}, 2)]);
  assert.deepEqual(r.loaded, ['t.b']);
  assert.deepEqual(r.logs, ['t.b load 2']);
  assert.deepEqual((await apply([comp('a'), comp('b', {}, 2)])).loaded, []);
});

test('卸载：清理函数返回的 promise 完成后卸载才结束，重载在其之后加载', async () => {
  // 清理需要一段时间才能完成的组件
  fs.writeFileSync(path.join(dir, 'slow.mjs'), `export default {
  name: 'slow',
  apply(ctx) {
    ctx.log('load ' + ctx.config.n);
    ctx.effect(() => () => {
      ctx.log('closing ' + ctx.config.n);
      return new Promise(resolve => setTimeout(resolve, 30)).then(() => ctx.log('closed ' + ctx.config.n));
    });
  },
};
`);
  await start([comp('slow', { n: 1 })]);
  const r = await apply([comp('slow', { n: 2 })]);
  assert.deepEqual(r.logs, ['t.slow closing 1', 't.slow closed 1', 't.slow load 2']);
  assert.deepEqual((await apply([])).logs, ['t.slow closing 2', 't.slow closed 2']);
});

test('停止：卸载全部组件，清理函数返回的 promise 均完成后回 stopped', async () => {
  await start([comp('slow', { n: 5 })]);
  const from = posted.length;
  send({ t: 'stop' });
  const end = await seen(m => m.t === 'stopped', from);
  assert.deepEqual(lines(posted.slice(from, end)), ['t.slow closing 5', 't.slow closed 5']);
});

test('总线：已卸载的组件不再接收后续消息，重载的组件仅接收一次', async () => {
  await start([comp('a'), comp('b')]);
  assert.deepEqual(logsOf(() => send({ t: 'bus', channel: 'ch', data: 'x' })), ['t.a bus x', 't.b bus x']);
  const r = await apply([comp('b', { n: 1 })]);
  assert.deepEqual(r.loaded, ['t.b']);
  assert.deepEqual(logsOf(() => send({ t: 'bus', channel: 'ch', data: 'y' })), ['t.b bus y']);
});

// 发布状态的组件：加载时发布设置里的 state，并在总线上发一条；把手记在 globalThis 上，卸载后还能调
fs.writeFileSync(path.join(dir, 'state.mjs'), `export default {
  name: 'state-probe',
  apply(ctx) {
    globalThis.stateOf = globalThis.stateOf ?? {};
    globalThis.stateOf[ctx.id] = ctx.state;
    if (ctx.config.state === undefined) return;
    ctx.state.set(ctx.config.state);
    ctx.bus.send(ctx.id + '/after', 1);
    ctx.state.set(undefined);
  },
};
`);
const stateComp = (name: string, config: Record<string, unknown> = {}): HostComponent => (
  { id: `t.${name}`, file: path.join(dir, 'state.mjs'), mtime: 1, requires: {}, config, exposed: {} }
);
const stateOf = (id: string): { set(value: unknown): void } | undefined => (globalThis as { stateOf?: Record<string, { set(value: unknown): void }> }).stateOf?.[id];
// 进程发出的状态和总线消息
const stateMessages = (list: readonly FromProcess[]): unknown[] => list.flatMap(m => (m.t === 'state' || (m.t === 'bus' && m.channel.endsWith('/after')) ? [m] : []));

test('组件的状态：set 发给宿主(undefined 按 null)，和总线消息按发出的先后；卸载完时发清空，没发布过的不发；卸载后的把手不再发', async () => {
  await start([]);
  let from = posted.length;
  await apply([stateComp('s', { state: { n: 1 } }), stateComp('quiet')]);
  assert.deepEqual(stateMessages(posted.slice(from)), [
    { t: 'state', component: 't.s', value: { n: 1 } },
    { t: 'bus', channel: 't.s/after', data: 1 },
    { t: 'state', component: 't.s', value: null },
  ]);
  // 重载：卸载完清空，加载后发布新的
  from = posted.length;
  await apply([stateComp('s', { state: 2 }), stateComp('quiet')]);
  assert.deepEqual(stateMessages(posted.slice(from)).filter(m => (m as FromProcess).t === 'state'), [
    { t: 'state', component: 't.s', value: null },
    { t: 'state', component: 't.s', value: 2 },
    { t: 'state', component: 't.s', value: null },
  ]);
  const old = stateOf('t.s');
  from = posted.length;
  await apply([]);
  assert.deepEqual(stateMessages(posted.slice(from)), [{ t: 'state', component: 't.s', value: null }]);
  from = posted.length;
  old?.set(3);
  stateOf('t.quiet')?.set(4);
  assert.deepEqual(posted.slice(from), []);
});

// 把手记录在 globalThis.lateHandles 中的组件(各次加载的依次排在后面)，由测试直接调用
fs.writeFileSync(path.join(dir, 'late.mjs'), `export default {
  name: 'late-probe',
  apply(ctx) {
    (globalThis.lateHandles ??= []).push({ status: ctx.status, relay: ctx.relay, panels: ctx.panels, canvas: ctx.canvas, xr: ctx.xr });
  },
};
`);
const lateComp = (n: number): HostComponent => ({ id: 't.late', file: path.join(dir, 'late.mjs'), mtime: 1, requires: {}, config: { n }, exposed: {} });
const lateHandles = (): Pick<MainContext, 'status' | 'relay' | 'panels' | 'canvas' | 'xr'>[] => (globalThis as { lateHandles?: ReturnType<typeof lateHandles> }).lateHandles ?? [];

test('组件重载后，先前加载的把手上迟到的调用：状态栏、登记提供方、打开页面、取用 VR 运行时均不发消息，重新加载的正常发送', async () => {
  await start([lateComp(1)]);
  await apply([lateComp(2)]);
  const [old, fresh] = lateHandles();
  if (!old || !fresh) return assert.fail('未加载过');
  const size = { width: 100, height: 50, scale: 1, fps: 30 } as const;
  const use = (h: typeof old): void => {
    h.status.set({ led: 'ok', label: 'x' });
    h.relay.serve('panels', {} as never);
    h.panels.open('a.clock');
    h.canvas.open('canvas.js', size);
    h.xr.acquire();
  };
  const at = posted.length;
  use(old);
  assert.deepEqual(posted.slice(at), []);
  use(fresh);
  assert.deepEqual(posted.slice(at).map(m => m.t), ['status', 'rvServe', 'pnOpen', 'pnCanvas', 'xrAcquire']);
  // 重新加载的组件的页面和登记不受影响：迟到的打开不顶替它们，卸载时各自释放
  use(old);
  assert.equal(posted.length, at + 5);
  await apply([]);
  assert.deepEqual(posted.slice(at + 5).filter(m => 'component' in m && m.component === 't.late').map(m => m.t).sort(), ['pnClose', 'pnClose', 'rvClose', 'status', 'xrRelease']);
});

// 把读到的 ctx.exposed、apply 收到的设置、ctx.config 写进日志的组件
const EXPOSED_PLUGIN = `export default {
  name: 'exposed-probe',
  apply(ctx, config) {
    ctx.log('exposed ' + JSON.stringify(ctx.exposed));
    ctx.log('config ' + JSON.stringify(config) + ' ' + JSON.stringify(ctx.config));
  },
};
`;
fs.writeFileSync(path.join(dir, 'exposed.mjs'), EXPOSED_PLUGIN);
// 条目里带 exposed 的组件：自己的设置是 { n: 1 }
const exposedComp = (exposed: HostComponent['exposed']): HostComponent => ({ id: 't.exposed', file: path.join(dir, 'exposed.mjs'), mtime: 1, requires: {}, config: { n: 1 }, exposed });

test('服务交出的设置：组件在 ctx.exposed 读到条目里的 exposed，apply 收到的设置和 ctx.config 里只有自己的；只有 exposed 变了时重载这一个组件', async () => {
  const cloud = { cloud: { apiKey: 'sk-1', domain: 'a.com' } };
  const first = await start([exposedComp(cloud), comp('a')]);
  assert.deepEqual(first.logs, ['t.exposed exposed {"cloud":{"apiKey":"sk-1","domain":"a.com"}}', 't.exposed config {"n":1} {"n":1}', 't.a load 1']);
  // 内容一样的另一份：不重载
  assert.deepEqual((await apply([exposedComp(structuredClone(cloud)), comp('a')])).loaded, []);
  // 一项的值变了
  const changed = await apply([exposedComp({ cloud: { apiKey: 'sk-2', domain: 'a.com' } }), comp('a')]);
  assert.deepEqual([changed.loaded, changed.logs], [['t.exposed'], ['t.exposed exposed {"cloud":{"apiKey":"sk-2","domain":"a.com"}}', 't.exposed config {"n":1} {"n":1}']]);
  // 多了一个服务名
  const more = await apply([exposedComp({ cloud: { apiKey: 'sk-2', domain: 'a.com' }, key: { apiKey: '' } }), comp('a')]);
  assert.deepEqual([more.loaded, more.logs[0]], [['t.exposed'], 't.exposed exposed {"cloud":{"apiKey":"sk-2","domain":"a.com"},"key":{"apiKey":""}}']);
  // 一个服务名都没有：读到空对象
  const none = await apply([exposedComp({}), comp('a')]);
  assert.deepEqual([none.loaded, none.logs], [['t.exposed'], ['t.exposed exposed {}', 't.exposed config {"n":1} {"n":1}']]);
});

// 读不到 cloud 服务交出的设置就抛出的组件；读到时把密钥写进日志
const NEED_PLUGIN = `export default {
  name: 'need-probe',
  apply(ctx) {
    if (!ctx.exposed.cloud) throw new Error('service "cloud" exposes no settings');
    ctx.log('key ' + ctx.exposed.cloud.apiKey);
  },
};
`;
fs.writeFileSync(path.join(dir, 'need.mjs'), NEED_PLUGIN);
const needComp = (exposed: HostComponent['exposed']): HostComponent => ({ id: 't.need', file: path.join(dir, 'need.mjs'), mtime: 1, requires: { cloud: {} }, config: {}, exposed });

test('服务交出的设置：同一进程中的组件分别读取；读取失败即抛出的组件加载失败并附带原因，其他组件正常加载，提供设置后重载成功', async () => {
  await apply([]);
  const cloud = { cloud: { apiKey: 'sk-1' } };
  const during = await exchange({ t: 'apply', components: [needComp({}), exposedComp(cloud), comp('a')] });
  const loads = during.flatMap(x => (x.t === 'loaded' && x.component !== END ? [[x.component, x.error]] : []));
  assert.deepEqual(loads, [['t.need', 'service "cloud" exposes no settings'], ['t.exposed', undefined], ['t.a', undefined]]);
  assert.deepEqual(lines(during), ['t.exposed exposed {"cloud":{"apiKey":"sk-1"}}', 't.exposed config {"n":1} {"n":1}', 't.a load 1']);
  // 条目中包含 cloud 后：仅重载该组件，读取的是自身条目中的值，而非相邻组件的值
  const fixed = await apply([needComp({ cloud: { apiKey: 'sk-9' } }), exposedComp(cloud), comp('a')]);
  assert.deepEqual([fixed.loaded, fixed.logs], [['t.need'], ['t.need key sk-9']]);
});

test('加载时抛出没有文字的错误：加载失败，原因是错误的名字和错误码', async () => {
  fs.writeFileSync(path.join(dir, 'silent.mjs'), `export default {
    name: 'silent',
    apply() { throw Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' }); },
  };`);
  const during = await exchange({ t: 'apply', components: [comp('silent')] });
  assert.deepEqual(during.flatMap(x => (x.t === 'loaded' && x.component !== END ? [[x.component, x.error]] : [])), [['t.silent', 'AggregateError (ECONNREFUSED)']]);
  await apply([]);
});

// 关闭句柄时调 fn，到这项测试结束为止
function onClose(t: TestContext, fn: (handle: unknown) => void): void {
  closing = fn;
  t.after(() => { closing = () => undefined; });
}

// 记录关闭的每个句柄和当时已经发出的消息条数
function recordCloses(t: TestContext): { handle: unknown; at: number }[] {
  const closes: { handle: unknown; at: number }[] = [];
  onClose(t, handle => void closes.push({ handle, at: posted.length }));
  return closes;
}

// ---- 远程服务、应用信息 ----

// 用或提供远程服务的组件。设置的 use 是要用的服务名：状态变了写日志(who 为 true 时带上当时读到的生效提供方)；
// every 是要使用全部提供方的服务名；wait 是获取这两个把手时给出的 waitMs。总线的 rv 频道指定本组件 id 时执行相应操作
// (读状态、读生效的提供方、tell、call、带着 options 再取一次把手)。
// serve 是要提供的服务名：收到的调用写入日志，登记的生效状态变化时写入日志；总线的 rv 频道指定本组件时发布状态、撤销登记、重新登记、
// 读把手上的生效没有、取消生效没有的回调
const RV_PLUGIN = `export default {
  name: 'rv-probe',
  apply(ctx) {
    const { use, serve, every, wait, who } = ctx.config;
    const given = wait === undefined ? undefined : { waitMs: wait };
    const impl = tag => ({
      echo: (caller, ...args) => { ctx.log(tag + 'echo ' + JSON.stringify(caller) + ' ' + JSON.stringify(args)); return args; },
      later: async (caller, text) => 'late ' + text,
      boom: () => { throw new Error('bad call'); },
      blank: () => { throw new Error(''); },
      refuse: async () => { throw new Error('bad later'); },
      big: () => 10n,
      fn: () => () => 0,
    });
    let handle = serve ? ctx.relay.serve(serve, impl('')) : null;
    const unwatch = handle?.watch(on => ctx.log('active ' + on));
    let old = null;
    const remote = use ? ctx.relay.use(use, given) : null;
    remote?.watch(s => ctx.log('watch ' + JSON.stringify(s) + (who ? ' by ' + remote.provider : '')));
    const all = every ? ctx.relay.every(every, given) : null;
    all?.watch(list => ctx.log('every ' + JSON.stringify(list)));
    ctx.bus.on('rv', d => {
      if (d.who !== ctx.id) return;
      if (d.op === 'provider') ctx.log('provider ' + ctx.relay.use(use).provider);
      if (d.op === 'wait') d.every ? ctx.relay.every(every, d.options) : ctx.relay.use(use, d.options);
      if (d.op === 'list') ctx.log('list ' + JSON.stringify(ctx.relay.every(every).list));
      if (d.op === 'tellTo') all.tell(d.to, d.method, ...d.args);
      if (d.op === 'callTo') all.call(d.to, d.method, ...d.args).then(v => ctx.log('result ' + JSON.stringify(v)), e => ctx.log('failed ' + e.message));
      if (d.op === 'state') ctx.log('state ' + JSON.stringify(ctx.relay.use(use).state));
      if (d.op === 'tell') remote.tell(d.method, ...d.args);
      if (d.op === 'call') remote.call(d.method, ...d.args).then(v => ctx.log('result ' + JSON.stringify(v)), e => ctx.log('failed ' + e.message));
      if (d.op === 'publish') handle.publish(d.state);
      if (d.op === 'close') handle.close();
      if (d.op === 'again') { old = handle; handle = ctx.relay.serve(serve, impl('2:')); handle.watch(on => ctx.log('2:active ' + on)); }
      if (d.op === 'active') ctx.log('is ' + handle.active);
      if (d.op === 'oldActive') ctx.log('old ' + old.active);
      if (d.op === 'unwatch') unwatch();
      if (d.op === 'old') { old.publish('stale'); old.close(); }
    });
  },
};
`;
for (const name of ['rv-a', 'rv-b', 'rv-c']) fs.writeFileSync(path.join(dir, `${name}.mjs`), RV_PLUGIN);

// 读取应用信息、开关组件、读写剪贴板的组件：总线的 app 频道指定本组件 id 时执行相应操作，结果写入日志
const APP_PLUGIN = `export default {
  name: 'app-probe',
  apply(ctx) {
    ctx.log('info ' + ctx.app.info.locale + ' ' + ctx.app.info.version);
    ctx.app.watch(info => ctx.log('watch ' + info.locale + ' ' + (ctx.app.info === info)));
    const done = what => v => ctx.log(what + ' ' + JSON.stringify(v));
    const failed = what => e => ctx.log(what + ' failed ' + e.message);
    const ops = {
      setOn: () => ctx.app.setOn('t.out', false),
      clipWrite: () => ctx.app.clipboard.write('copied'),
      clipRead: () => ctx.app.clipboard.read().then(done('clip'), failed('clip')),
    };
    ctx.bus.on('app', d => { if (d.who === ctx.id) ops[d.op](); });
  },
};
`;
for (const name of ['app-a', 'app-b']) fs.writeFileSync(path.join(dir, `${name}.mjs`), APP_PLUGIN);

// 设置里要用的远程服务在清单 requires 里的写法：use 的名字为 {}，every 的名字为 { every: true }
const declared = ({ use, every }: Record<string, unknown>): Record<string, Need> => ({
  ...(typeof use === 'string' ? { [use]: {} } : {}), ...(typeof every === 'string' ? { [every]: { every: true } } : {}),
});
// 一个用远程服务的组件：id 为 t.<名字>；requires 是它的清单里的，不给时写明设置里要用的名字
const rvComp = (name: string, config: Record<string, unknown>, requires = declared(config)): HostComponent => (
  { id: `t.${name}`, file: path.join(dir, `${name}.mjs`), mtime: 1, requires, config, exposed: {} }
);
const appComp = (name: string, config: Record<string, unknown> = {}): HostComponent => ({ id: `t.${name}`, file: path.join(dir, `${name}.mjs`), mtime: 1, requires: {}, config, exposed: {} });

// 应用信息里的一个组件：requires 是它的清单里的
const infoRow = (id: string, requires: Record<string, Need> = {}): AppInfo['components'][number] => ({
  id, name: id, dir: '', on: true, active: true, serves: [],
  manifest: { id, name: id, version: '1.0.0', author: 'x', license: 'MIT', settings: [], sections: [], enabled: true, provides: {}, requires, contributes: {} },
});
// 发送应用信息：t.rv-a、t.rv-b 的清单给 clock 写了 every
const declareEvery = (): void => send({ t: 'info', info: { ...BOOT_INFO, components: ['t.rv-a', 't.rv-b'].map(id => infoRow(id, { clock: { every: true } })) } });

// 第 from 条起组件进程发出的远程服务消息
const rvPosted = (from: number): FromProcess[] => posted.slice(from).filter(m => m.t.startsWith('rv'));
// 让组件做一件事
const rv = (who: string, op: string, more: Record<string, unknown> = {}): void => send({ t: 'bus', channel: 'rv', data: { who, op, ...more } });
const app = (who: string, op: string): void => send({ t: 'bus', channel: 'app', data: { who, op } });
// 等待组件中 promise 后续的代码执行完毕
const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

test('远程服务(使用侧)：本进程首个使用的组件订阅一次，最后一个停止使用后才退订；状态到达时调用每个组件的回调，已卸载的组件不调用', async () => {
  await apply([]);
  let at = posted.length;
  const first = await apply([rvComp('rv-a', { use: 'keyboard' }), rvComp('rv-b', { use: 'keyboard' }), rvComp('rv-c', { use: 'clock' })]);
  assert.deepEqual(first.loaded, ['t.rv-a', 't.rv-b', 't.rv-c']);
  assert.deepEqual(rvPosted(at), [{ t: 'rvUse', name: 'keyboard', on: true }, { t: 'rvUse', name: 'clock', on: true }]);
  // 状态还没到时为 null
  assert.deepEqual(logsOf(() => rv('t.rv-a', 'state')), ['t.rv-a state null']);
  // 状态到达：使用该名称的组件均调用一次回调，读取到最新状态；其他名称的不调用
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'keyboard', state: { text: 'a' }, provider: 'x.ime' })), ['t.rv-a watch {"text":"a"}', 't.rv-b watch {"text":"a"}']);
  assert.deepEqual(logsOf(() => rv('t.rv-b', 'state')), ['t.rv-b state {"text":"a"}']);
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'clock', state: '12:00', provider: 'x.clock' })), ['t.rv-c watch "12:00"']);
  // 提供方不存在：状态为 null；无人使用的名称的状态予以丢弃
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'keyboard', state: null, provider: null })), ['t.rv-a watch null', 't.rv-b watch null']);
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'panels', state: {}, provider: 'x.vr' })), []);
  // 卸载一个组件：仍有组件使用时不退订；不再调用其回调
  at = posted.length;
  await apply([rvComp('rv-b', { use: 'keyboard' }), rvComp('rv-c', { use: 'clock' })]);
  assert.deepEqual(rvPosted(at), []);
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'keyboard', state: 1, provider: 'x.ime' })), ['t.rv-b watch 1']);
  // 最后一个也卸载：退订；之后再有组件用，重新订阅，状态从 null 起
  at = posted.length;
  await apply([rvComp('rv-c', { use: 'clock' })]);
  assert.deepEqual(rvPosted(at), [{ t: 'rvUse', name: 'keyboard', on: false }]);
  at = posted.length;
  await apply([rvComp('rv-a', { use: 'keyboard' }), rvComp('rv-c', { use: 'clock' })]);
  assert.deepEqual(rvPosted(at), [{ t: 'rvUse', name: 'keyboard', on: true }]);
  assert.deepEqual(logsOf(() => rv('t.rv-a', 'state')), ['t.rv-a state null']);
});

test('远程服务(使用侧)：tell 不带 req、按发出的先后发给宿主；call 带 req，宿主回的结果或错误交给调用方；都带上组件 id', async () => {
  await start([rvComp('rv-a', { use: 'keyboard' }), rvComp('rv-b', { use: 'keyboard' })]);
  let at = posted.length;
  rv('t.rv-a', 'tell', { method: 'act', args: [{ kind: 'key', code: 'KeyA' }] });
  rv('t.rv-b', 'tell', { method: 'insert', args: ['x'] });
  rv('t.rv-a', 'tell', { method: 'dictationEnded', args: [] });
  assert.deepEqual(rvPosted(at), [
    { t: 'rvCall', component: 't.rv-a', name: 'keyboard', method: 'act', args: [{ kind: 'key', code: 'KeyA' }] },
    { t: 'rvCall', component: 't.rv-b', name: 'keyboard', method: 'insert', args: ['x'] },
    { t: 'rvCall', component: 't.rv-a', name: 'keyboard', method: 'dictationEnded', args: [] },
  ]);
  at = posted.length;
  rv('t.rv-a', 'call', { method: 'insert', args: ['y', 2] });
  rv('t.rv-b', 'call', { method: 'insert', args: [] });
  const calls = rvPosted(at).flatMap(m => (m.t === 'rvCall' ? [m] : []));
  assert.deepEqual(calls.map(m => [m.component, m.name, m.method, m.args, typeof m.req]), [
    ['t.rv-a', 'keyboard', 'insert', ['y', 2], 'number'],
    ['t.rv-b', 'keyboard', 'insert', [], 'number'],
  ]);
  assert.notEqual(calls[0]?.req, calls[1]?.req);
  const from = posted.length;
  send({ t: 'reply', req: calls[1]?.req ?? -1, value: null, error: '没有提供 keyboard 的组件' });
  send({ t: 'reply', req: calls[0]?.req ?? -1, value: { ok: true } });
  await tick();
  assert.deepEqual(lines(posted.slice(from)), ['t.rv-b failed 没有提供 keyboard 的组件', 't.rv-a result {"ok":true}']);
  // 宿主返回的错误不含文字：仍按失败返回给调用方
  at = posted.length;
  rv('t.rv-a', 'call', { method: 'insert', args: [] });
  const blank = rvPosted(at).flatMap(m => (m.t === 'rvCall' ? [m.req ?? -1] : []))[0] ?? -1;
  at = posted.length;
  send({ t: 'reply', req: blank, value: null, error: '' });
  await tick();
  assert.deepEqual(lines(posted.slice(at)), ['t.rv-a failed ']);
});

test('远程服务(使用侧)：宿主发来的生效提供方记录在把手上，调用状态回调时已更新；状态未变但提供方变化时同样调用；非字符串值视为无', async () => {
  await start([rvComp('rv-a', { use: 'keyboard', who: true })]);
  // 宿主还没发来时为 null
  assert.deepEqual(logsOf(() => rv('t.rv-a', 'provider')), ['t.rv-a provider null']);
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'keyboard', state: null, provider: 'x.ime' })), ['t.rv-a watch null by x.ime']);
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'keyboard', state: { text: 'a' }, provider: 'x.ime' })), ['t.rv-a watch {"text":"a"} by x.ime']);
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'keyboard', state: { text: 'a' }, provider: 'y.ime' })), ['t.rv-a watch {"text":"a"} by y.ime']);
  assert.deepEqual(logsOf(() => rv('t.rv-a', 'provider')), ['t.rv-a provider y.ime']);
  // 其他名称的状态不影响它
  send({ t: 'rvState', name: 'clock', state: 1, provider: 'x.clock' });
  assert.deepEqual(logsOf(() => rv('t.rv-a', 'provider')), ['t.rv-a provider y.ime']);
  // 没有提供方了、发来的不是字符串：null
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'keyboard', state: null, provider: null })), ['t.rv-a watch null by null']);
  send({ t: 'rvState', name: 'keyboard', state: 1, provider: 'x.ime' });
  assert.deepEqual(logsOf(() => send({ t: 'rvState', name: 'keyboard', state: 1, provider: 7 as unknown as string })), ['t.rv-a watch 1 by null']);
  // 组件重载后重新订阅：从 null 起
  send({ t: 'rvState', name: 'keyboard', state: 1, provider: 'x.ime' });
  await apply([rvComp('rv-a', { use: 'keyboard', who: true, n: 1 })]);
  assert.deepEqual(logsOf(() => rv('t.rv-a', 'provider')), ['t.rv-a provider null']);
});

test('远程服务(使用侧)：获取把手时给出的 waitMs 附带在该把手等待结果的调用中，未给出的不附带；再次获取时以后给出的为准，未给出或非数值时沿用；use 与 every 的把手分别记录', async () => {
  await start([rvComp('rv-a', { use: 'keyboard', every: 'clock', wait: 45_000 }), rvComp('rv-b', { use: 'keyboard', every: 'clock' })]);
  // run 期间发出的调用：发它的组件、指定的提供方、等不等结果、带的 wait(没带为 none)
  const callsOf = (run: () => void): unknown[][] => {
    const at = posted.length;
    run();
    return rvPosted(at).flatMap(m => (m.t === 'rvCall' ? [[m.component, m.to ?? '', m.req === undefined ? 'tell' : 'call', 'wait' in m ? m.wait : 'none']] : []));
  };
  const each = (who: string): void => {
    rv(who, 'call', { method: 'insert', args: [] });
    rv(who, 'tell', { method: 'insert', args: [] });
    rv(who, 'callTo', { to: 'x.one', method: 'send', args: [] });
    rv(who, 'tellTo', { to: 'x.one', method: 'send', args: [] });
  };
  // 已给出时：等待结果的调用包含该值，不等待结果的不包含
  assert.deepEqual(callsOf(() => each('t.rv-a')), [
    ['t.rv-a', '', 'call', 45_000], ['t.rv-a', '', 'tell', 'none'], ['t.rv-a', 'x.one', 'call', 45_000], ['t.rv-a', 'x.one', 'tell', 'none'],
  ]);
  // 同一个进程里没给的组件：都不带
  assert.deepEqual(callsOf(() => each('t.rv-b')), [
    ['t.rv-b', '', 'call', 'none'], ['t.rv-b', '', 'tell', 'none'], ['t.rv-b', 'x.one', 'call', 'none'], ['t.rv-b', 'x.one', 'tell', 'none'],
  ]);
  // 再次获取 use 的把手并指定 30 秒：先前获取的把手发出的调用同样采用该值；every 的把手不变
  rv('t.rv-a', 'wait', { options: { waitMs: 30_000 } });
  assert.deepEqual(callsOf(() => each('t.rv-a')).map(c => c[3]), [30_000, 'none', 45_000, 'none']);
  // 再取时没给、给的不是数：沿用
  rv('t.rv-a', 'wait', {});
  rv('t.rv-a', 'wait', { options: {} });
  rv('t.rv-a', 'wait', { options: { waitMs: '5' } });
  assert.deepEqual(callsOf(() => each('t.rv-a')).map(c => c[3]), [30_000, 'none', 45_000, 'none']);
  // 再次获取 every 的把手：仅更新该把手；首次获取时未指定的组件，再次获取时指定也生效
  rv('t.rv-a', 'wait', { every: true, options: { waitMs: 20_000 } });
  rv('t.rv-b', 'wait', { options: { waitMs: 60_000 } });
  assert.deepEqual(callsOf(() => each('t.rv-a')).map(c => c[3]), [30_000, 'none', 20_000, 'none']);
  assert.deepEqual(callsOf(() => each('t.rv-b')).map(c => c[3]), [60_000, 'none', 'none', 'none']);
  // 组件重载后是新的把手：设置里没给就不带
  await apply([rvComp('rv-a', { use: 'keyboard', every: 'clock' }), rvComp('rv-b', { use: 'keyboard', every: 'clock' })]);
  assert.deepEqual(callsOf(() => each('t.rv-a')).map(c => c[3]), ['none', 'none', 'none', 'none']);
});

test('远程服务(全部提供方)：本进程首个使用的组件订阅一次，最后一个停止使用后才退订；名单到达时调用每个组件的回调；调用附带指定的组件', async () => {
  await apply([]);
  let at = posted.length;
  await apply([rvComp('rv-a', { every: 'clock' }), rvComp('rv-b', { every: 'clock' })]);
  assert.deepEqual(rvPosted(at), [{ t: 'rvEvery', name: 'clock', on: true }]);
  // 名单还没到时是空的
  assert.deepEqual(logsOf(() => rv('t.rv-a', 'list')), ['t.rv-a list []']);
  const list = [{ component: 'x.one', state: { live: true } }, { component: 'x.two', state: null }];
  const text = JSON.stringify(list);
  assert.deepEqual(logsOf(() => send({ t: 'rvList', name: 'clock', list })), [`t.rv-a every ${text}`, `t.rv-b every ${text}`]);
  assert.deepEqual(logsOf(() => rv('t.rv-b', 'list')), [`t.rv-b list ${text}`]);
  // 无人使用的名称的名单予以丢弃
  assert.deepEqual(logsOf(() => send({ t: 'rvList', name: 'keyboard', list })), []);
  at = posted.length;
  rv('t.rv-a', 'tellTo', { to: 'x.one', method: 'send', args: ['hi'] });
  rv('t.rv-b', 'callTo', { to: 'x.two', method: 'send', args: [] });
  const calls = rvPosted(at).flatMap(m => (m.t === 'rvCall' ? [m] : []));
  assert.deepEqual(calls[0], { t: 'rvCall', component: 't.rv-a', name: 'clock', to: 'x.one', method: 'send', args: ['hi'] });
  assert.deepEqual(calls[1], { t: 'rvCall', component: 't.rv-b', name: 'clock', to: 'x.two', method: 'send', args: [], req: calls[1]?.req });
  at = posted.length;
  send({ t: 'reply', req: calls[1]?.req ?? -1, value: ['x.two'] });
  await tick();
  assert.deepEqual(lines(posted.slice(at)), ['t.rv-b result ["x.two"]']);
  // 卸载一个：还有组件在用，不退订；最后一个也卸载才退订
  at = posted.length;
  await apply([rvComp('rv-b', { every: 'clock' })]);
  assert.deepEqual(rvPosted(at), []);
  assert.deepEqual(logsOf(() => send({ t: 'rvList', name: 'clock', list: [] })), ['t.rv-b every []']);
  at = posted.length;
  await apply([]);
  assert.deepEqual(rvPosted(at), [{ t: 'rvEvery', name: 'clock', on: false }]);
});

// 组件 t.rv-a 以清单 requires 加载，同一进程里的 t.rv-b 的清单写了 clock、keyboard；给出 t.rv-a 的加载错误和进程发出的订阅
async function useWith(config: Record<string, unknown>, requires: Record<string, Need>): Promise<{ error: string | undefined; subscribed: FromProcess[] }> {
  await apply([]);
  const during = await exchange({ t: 'apply', components: [rvComp('rv-a', config, requires), rvComp('rv-b', {}, { keyboard: {}, clock: { every: true } })] });
  const errors = during.flatMap(m => (m.t === 'loaded' && m.component === 't.rv-a' ? [m.error] : []));
  return { error: errors[0], subscribed: during.filter(m => m.t === 'rvUse' || m.t === 'rvEvery') };
}

test('远程服务(使用侧)：use 的名字没写进本组件清单的 requires 时抛出异常，组件加载失败且不订阅；其他组件写了不算，自己提供的名字也要写，写成可选的能用', async () => {
  const cases: [Record<string, unknown>, Record<string, Need>][] = [
    [{ use: 'keyboard' }, {}], [{ use: 'keyboard' }, { clock: {} }], [{ use: 'keyboard', serve: 'keyboard' }, {}], [{ use: 'constructor' }, {}],
  ];
  for (const [config, requires] of cases) {
    const { error, subscribed } = await useWith(config, requires);
    assert.equal(error, `使用远程服务 ${String(config['use'])}，须在清单的 requires 中写 "${String(config['use'])}": {}`);
    assert.deepEqual(subscribed, []);
  }
  const allowed: Need[] = [{}, { optional: true }];
  for (const need of allowed) {
    assert.deepEqual(await useWith({ use: 'keyboard' }, { keyboard: need }), { error: undefined, subscribed: [{ t: 'rvUse', name: 'keyboard', on: true }] });
  }
});

test('远程服务(使用侧)：清单的 requires 变了时组件重载，按新的 requires 判断', async () => {
  await start([rvComp('rv-a', { use: 'keyboard' })]);
  const during = await exchange({ t: 'apply', components: [rvComp('rv-a', { use: 'keyboard' }, {})] });
  assert.match(during.flatMap(m => (m.t === 'loaded' && m.component === 't.rv-a' ? [m.error ?? ''] : []))[0] ?? '', /使用远程服务 keyboard/);
  assert.deepEqual((await apply([rvComp('rv-a', { use: 'keyboard' })])).loaded, ['t.rv-a']);
});

test('远程服务(全部提供方)：本组件的清单没给这个名字写 every 时抛出异常，组件加载失败且不订阅；其他组件写了不算，写了才能用', async () => {
  const cases: Record<string, Need>[] = [{}, { clock: {} }, { clock: { optional: true } }, { keyboard: { every: true } }];
  for (const requires of cases) {
    const { error, subscribed } = await useWith({ every: 'clock' }, requires);
    assert.equal(error, '使用 clock 的全部提供方，须在清单的 requires 中写 "clock": { "every": true }');
    assert.deepEqual(subscribed, []);
  }
  assert.deepEqual(await useWith({ every: 'clock' }, { clock: { every: true } }), { error: undefined, subscribed: [{ t: 'rvEvery', name: 'clock', on: true }] });
});

test('远程服务(使用侧)：use 全部提供者都用的名字时记一行警告，照常订阅；同一个组件再次获取不重复记录', async t => {
  t.after(() => send({ t: 'info', info: BOOT_INFO }));
  await apply([]);
  declareEvery();
  const at = posted.length;
  const r = await apply([rvComp('rv-c', { use: 'clock' })]);
  assert.deepEqual(r.logs, ['t.rv-c uses clock, but all its providers are used: the state stays null']);
  assert.deepEqual(posted.slice(at).flatMap(m => (m.t === 'log' && m.component === 't.rv-c' ? [m.level] : [])), ['warn']);
  assert.deepEqual(rvPosted(at), [{ t: 'rvUse', name: 'clock', on: true }]);
  assert.deepEqual(logsOf(() => rv('t.rv-c', 'state')), ['t.rv-c state null']);
});

test('远程服务(提供侧)：登记、发布、撤销均附带组件 id；宿主转发的调用交由实现处理，第一个参数为调用者；结果和错误返回宿主', async t => {
  await apply([]);
  let at = posted.length;
  await apply([rvComp('rv-a', { serve: 'keyboard' }), rvComp('rv-b', { serve: 'keyboard' })]);
  assert.deepEqual(rvPosted(at), [{ t: 'rvServe', component: 't.rv-a', name: 'keyboard' }, { t: 'rvServe', component: 't.rv-b', name: 'keyboard' }]);
  at = posted.length;
  rv('t.rv-a', 'publish', { state: { text: 'a' } });
  assert.deepEqual(rvPosted(at), [{ t: 'rvState', component: 't.rv-a', name: 'keyboard', state: { text: 'a' } }]);

  const caller = { component: 'x.user', where: 'process' as const };
  const invoke = (component: string, method: string, args: unknown[], req?: number): ToProcess => (
    { t: 'rvInvoke', name: 'keyboard', component, method, args, caller, ...(req === undefined ? {} : { req }) }
  );
  // 同步的结果、异步的结果、同步抛出、异步拒绝、没有这个方法、原型上的方法、这个组件没提供、结果传不了、抛出的错误没有文字
  at = posted.length;
  const logs = logsOf(() => {
    send(invoke('t.rv-a', 'echo', ['hi', { n: 1 }], 1));
    send(invoke('t.rv-b', 'echo', [], 2));
    send(invoke('t.rv-a', 'later', ['x'], 3));
    send(invoke('t.rv-a', 'boom', [], 4));
    send(invoke('t.rv-a', 'refuse', [], 5));
    send(invoke('t.rv-a', 'missing', [], 6));
    send(invoke('t.rv-a', 'toString', [], 7));
    send(invoke('t.none', 'echo', [], 8));
    send(invoke('t.rv-a', 'big', [], 9));
    send(invoke('t.rv-a', 'fn', [], 10));
    send(invoke('t.rv-a', 'blank', [], 11));
  });
  // 消息到达时即调用实现，按到达顺序
  assert.deepEqual(logs, [
    't.rv-a echo {"component":"x.user","where":"process"} ["hi",{"n":1}]',
    't.rv-b echo {"component":"x.user","where":"process"} []',
  ]);
  await tick();
  const results = rvPosted(at).flatMap(m => (m.t === 'rvResult' ? [m] : [])).sort((a, b) => a.req - b.req);
  assert.deepEqual(results.map(m => (m.error === undefined ? [m.req, m.value] : [m.req, 'error', m.error])), [
    [1, ['hi', { n: 1 }]], [2, []], [3, 'late x'],
    [4, 'error', 'bad call'], [5, 'error', 'bad later'],
    [6, 'error', 'keyboard 不存在方法 missing'], [7, 'error', 'keyboard 不存在方法 toString'],
    [8, 'error', '该组件未提供 keyboard'],
    [9, 10n],
    [10, 'error', results[9]?.error],
    [11, 'error', 'Error'],
  ]);
  assert.match(results[9]?.error ?? '', /could not be cloned/);

  // 不带 req 的调用：不回结果；出错只记日志(来源是提供方)，同一个组件的同一个服务 10 秒内只记一行
  const clock = { now: performance.now() };
  t.mock.method(performance, 'now', () => clock.now);
  const errors = (from: number): string[] => posted.slice(from).flatMap(m => (m.t === 'log' && m.level === 'error' ? [`${m.component} ${m.text}`] : []));
  at = posted.length;
  send(invoke('t.rv-a', 'echo', ['t']));
  send(invoke('t.rv-a', 'boom', []));
  send(invoke('t.rv-a', 'refuse', []));
  for (let i = 0; i < 50; i++) send(invoke('t.rv-a', 'missing', []));
  await tick();
  assert.deepEqual(rvPosted(at), []);
  assert.deepEqual(errors(at), ['t.rv-a keyboard.boom: bad call']);
  // 另一组件的同名服务分别记录
  at = posted.length;
  send(invoke('t.rv-b', 'missing', []));
  assert.deepEqual(errors(at), ['t.rv-b keyboard.missing: keyboard 不存在方法 missing']);
  // 差 1 毫秒到 10 秒：不记；到了：再记一行
  at = posted.length;
  clock.now += 9_999;
  send(invoke('t.rv-a', 'missing', []));
  assert.deepEqual(errors(at), []);
  clock.now += 1;
  send(invoke('t.rv-a', 'missing', []));
  send(invoke('t.rv-a', 'refuse', []));
  await tick();
  assert.deepEqual(errors(at), ['t.rv-a keyboard.missing: keyboard 不存在方法 missing']);
});

test('远程服务(提供侧)：撤销后无法发布、调用按失败返回；重新登记后先前的把手失效；组件卸载时自动撤销', async () => {
  await start([rvComp('rv-a', { serve: 'keyboard' }), rvComp('rv-b', { serve: 'clock' })]);
  const caller = { component: 'a.kb', where: 'panel' as const };
  // 重新登记：调用交由新的实现；先前把手的发布、撤销均不起作用
  let at = posted.length;
  rv('t.rv-a', 'again');
  rv('t.rv-a', 'old');
  assert.deepEqual(rvPosted(at), [{ t: 'rvServe', component: 't.rv-a', name: 'keyboard' }]);
  assert.deepEqual(logsOf(() => send({ t: 'rvInvoke', name: 'keyboard', component: 't.rv-a', method: 'echo', args: [1], caller })), ['t.rv-a 2:echo {"component":"a.kb","where":"panel"} [1]']);
  // 撤销：发送 rvClose；之后发布不发送消息，再次撤销不发送；调用按失败返回
  at = posted.length;
  rv('t.rv-a', 'close');
  rv('t.rv-a', 'publish', { state: 1 });
  rv('t.rv-a', 'close');
  send({ t: 'rvInvoke', req: 5, name: 'keyboard', component: 't.rv-a', method: 'echo', args: [], caller });
  await tick();
  assert.deepEqual(rvPosted(at), [{ t: 'rvClose', component: 't.rv-a', name: 'keyboard' }, { t: 'rvResult', req: 5, error: '该组件未提供 keyboard' }]);
  // 卸载：仍登记的服务自动撤销，已撤销的不再发送
  at = posted.length;
  await apply([]);
  assert.deepEqual(rvPosted(at), [{ t: 'rvClose', component: 't.rv-b', name: 'clock' }]);
});

test('远程服务(提供侧)：宿主告知的生效状态记录在把手上，变化时调用回调，未变化时不调用；同一进程中两个组件分别记录；重新登记、撤销、卸载后先前的把手读取为 false、不调用回调', async () => {
  await start([rvComp('rv-a', { serve: 'keyboard' }), rvComp('rv-b', { serve: 'keyboard' }), rvComp('rv-c', { serve: 'clock' })]);
  const active = (component: string, on: boolean, name = 'keyboard'): ToProcess => ({ t: 'rvActive', name, component, on });
  const ask = (...who: string[]): string[] => logsOf(() => { for (const id of who) rv(id, 'active'); });
  // 宿主还没说：都读到 false
  assert.deepEqual(ask('t.rv-a', 't.rv-b', 't.rv-c'), ['t.rv-a is false', 't.rv-b is false', 't.rv-c is false']);
  // 告知待命：与把手上的值相同，不调用回调
  assert.deepEqual(logsOf(() => send(active('t.rv-b', false))), []);
  // 告知生效：仅调用该组件的回调，仅该组件读取为 true
  assert.deepEqual(logsOf(() => send(active('t.rv-a', true))), ['t.rv-a active true']);
  assert.deepEqual(ask('t.rv-a', 't.rv-b', 't.rv-c'), ['t.rv-a is true', 't.rv-b is false', 't.rv-c is false']);
  // 重复相同通知、该组件未登记的名称、未知组件：均不调用回调
  assert.deepEqual(logsOf(() => {
    send(active('t.rv-a', true));
    send(active('t.rv-a', false, 'clock'));
    send(active('t.none', true));
  }), []);
  assert.deepEqual(ask('t.rv-a'), ['t.rv-a is true']);
  // 别的名字的登记各记各的
  assert.deepEqual(logsOf(() => send(active('t.rv-c', true, 'clock'))), ['t.rv-c active true']);
  // 生效方互换：两个组件分别调用各自的回调
  assert.deepEqual(logsOf(() => {
    send(active('t.rv-a', false));
    send(active('t.rv-b', true));
  }), ['t.rv-a active false', 't.rv-b active true']);
  assert.deepEqual(ask('t.rv-a', 't.rv-b'), ['t.rv-a is false', 't.rv-b is true']);
  // 取消回调后：不再调用，把手上仍可读取最新值
  rv('t.rv-a', 'unwatch');
  assert.deepEqual(logsOf(() => send(active('t.rv-a', true))), []);
  assert.deepEqual(ask('t.rv-a'), ['t.rv-a is true']);
  // 再登记一次：新把手从 false 起，前一个把手读到 false、它的回调不叫
  rv('t.rv-b', 'again');
  assert.deepEqual(logsOf(() => {
    rv('t.rv-b', 'active');
    rv('t.rv-b', 'oldActive');
  }), ['t.rv-b is false', 't.rv-b old false']);
  assert.deepEqual(logsOf(() => send(active('t.rv-b', true))), ['t.rv-b 2:active true']);
  assert.deepEqual(logsOf(() => rv('t.rv-b', 'oldActive')), ['t.rv-b old false']);
  // 撤销后：读取为 false，宿主之后的通知也不调用回调
  rv('t.rv-b', 'close');
  assert.deepEqual(logsOf(() => {
    send(active('t.rv-b', false));
    send(active('t.rv-b', true));
    rv('t.rv-b', 'active');
  }), ['t.rv-b is false']);
  // 卸载之后宿主发来的不叫回调、不记出错的日志
  const from = posted.length;
  await apply([]);
  const at = posted.length;
  send(active('t.rv-c', false, 'clock'));
  send(active('t.rv-a', false));
  assert.deepEqual(posted.slice(at), []);
  assert.deepEqual(rvPosted(from), [{ t: 'rvClose', component: 't.rv-a', name: 'keyboard' }, { t: 'rvClose', component: 't.rv-c', name: 'clock' }]);
});

test('应用信息：组件读取最新版本，变化时调用回调；已卸载的组件不调用', async () => {
  const first = await start([appComp('app-a'), appComp('app-b')]);
  assert.deepEqual(first.logs, ['t.app-a info ja 1.2.3', 't.app-b info ja 1.2.3']);
  const next: AppInfo = { ...BOOT_INFO, locale: 'en', version: '1.2.4' };
  assert.deepEqual(logsOf(() => send({ t: 'info', info: next })), ['t.app-a watch en true', 't.app-b watch en true']);
  const r = await apply([appComp('app-b', { n: 1 })]);
  // 重载的组件读取最新信息；已卸载组件的回调不调用，重载的组件仅调用一次
  assert.deepEqual(r.logs, ['t.app-b info en 1.2.4']);
  assert.deepEqual(logsOf(() => send({ t: 'info', info: { ...next, locale: 'ko' } })), ['t.app-b watch ko true']);
});

test('应用信息变化的次序：远程服务的把手重算时读到的已是新的应用信息，应用信息的回调调用时把手已重算', async () => {
  fs.writeFileSync(path.join(dir, 'order.mjs'), `export default {
  name: 'order-probe',
  apply(ctx) {
    ctx.app.watch(info => ctx.log('info ' + info.version + ' ' + handle.used));
    const handle = ctx.relay.serve('order', {});
    handle.watchUsed(used => ctx.log('used ' + used + ' ' + ctx.app.info.version));
  },
};
`);
  send({ t: 'info', info: BOOT_INFO });
  await start([appComp('order')]);
  send({ t: 'rvActive', name: 'order', component: 't.order', on: true });
  const wanted: AppInfo = { ...BOOT_INFO, version: '2.0.0', components: [infoRow('x.user', { order: {} })] };
  assert.deepEqual(logsOf(() => send({ t: 'info', info: wanted })), ['t.order used true 2.0.0', 't.order info 2.0.0 true']);
  assert.deepEqual(logsOf(() => send({ t: 'info', info: { ...BOOT_INFO, version: '2.0.1' } })), ['t.order used false 2.0.1', 't.order info 2.0.1 false']);
});

test('开关组件、剪贴板：发送给宿主的消息中，开关组件的消息附带发起组件的 id；带 req 的等待宿主答复', async () => {
  await start([appComp('app-a')]);
  let at = posted.length;
  for (const op of ['setOn', 'clipWrite']) app('t.app-a', op);
  assert.deepEqual(posted.slice(at), [{ t: 'setOn', component: 't.app-a', id: 't.out', on: false }, { t: 'clipWrite', text: 'copied' }]);
  at = posted.length;
  app('t.app-a', 'clipRead');
  const asked = posted.slice(at);
  const reqs = asked.map(m => ('req' in m ? m.req : undefined));
  assert.deepEqual(asked, [{ t: 'clipRead', req: reqs[0] }]);
  at = posted.length;
  send({ t: 'reply', req: reqs[0] ?? -1, value: 'pasted' });
  await tick();
  assert.deepEqual(lines(posted.slice(at)), ['t.app-a clip "pasted"']);
});

// ---- 面板目录和面板页面(ctx.panels) ----

// 开面板页面的组件。加载时把面板目录写进日志，目录变了也写；设置的 open 是要开的 [面板 id, 显示方式(可不写)]，
// frames 为 true 时登记帧回调；收到的大小、状态、丢弃的帧和帧均写入日志。总线的 pn 频道指定本组件 id 时执行相应操作
const PN_PLUGIN = `export default {
  name: 'pn-probe',
  apply(ctx) {
    ctx.log('panels ' + ctx.panels.list.map(p => p.id).join(','));
    ctx.panels.watch(list => ctx.log('list ' + list.map(p => p.id).join(',') + ' now ' + ctx.panels.list.length));
    const feeds = ctx.config.open.map(([id, mode]) => {
      const feed = ctx.panels.open(id, mode);
      feed.onSize((w, h) => ctx.log('size ' + id + ' ' + w + 'x' + h + ' feed ' + feed.width + 'x' + feed.height));
      feed.onState((s, d) => ctx.log('state ' + id + ' ' + s + ' ' + (d ?? '-') + ' feed ' + feed.state));
      feed.onDrop(seq => ctx.log('drop ' + id + ' #' + seq));
      if (ctx.config.frames === true) feed.onFrame(f => ctx.log('frame ' + id + ' #' + f.seq + ' ' + typeof f.handle + ' ' + f.handle + ' ' + f.width + 'x' + f.height));
      return feed;
    });
    ctx.bus.on('pn', ({ who, op, arg }) => {
      if (who !== ctx.id) return;
      for (const feed of feeds) {
        if (op === 'close') feed.close();
        if (op === 'release') feed.release(arg);
        if (op === 'input') feed.input(arg);
        if (op === 'paint') feed.setPainting(arg);
        if (op === 'fps') feed.setFrameRate(arg);
        if (op === 'throw') feed.onFrame(() => { throw new Error('bad frame'); });
        if (op === 'id') ctx.log('feed ' + feed.id + ' ' + feed.width + 'x' + feed.height + ' ' + feed.state);
      }
    });
  },
};
`;
for (const name of ['pn-a', 'pn-b']) fs.writeFileSync(path.join(dir, `${name}.mjs`), PN_PLUGIN);

const pnComp = (name: string, open: [string, string?][], frames = true): HostComponent => ({ id: `t.pn-${name}`, file: path.join(dir, `pn-${name}.mjs`), mtime: 1, requires: {}, config: { open, frames }, exposed: {} });
// 第 from 条起组件进程发出的面板页面消息
const pnPosted = (from: number): FromProcess[] => posted.slice(from).filter(m => m.t.startsWith('pn'));
// 经总线让一个组件对它开的面板页面做一件事
const pn = (who: string, op: string, arg?: unknown): void => send({ t: 'bus', channel: 'pn', data: { who, op, arg } });
const pnFrame = (component: string, id: string, seq: number, handle: string): ToProcess => ({ t: 'pnFrame', component, id, seq, handle, width: 960, height: 400 });

// 全部卸载后按 list 加载，返回加载期间发出的面板页面消息和日志
async function pnStart(list: HostComponent[]): Promise<{ sent: FromProcess[]; logs: string[] }> {
  await apply([]);
  const from = posted.length;
  const r = await apply(list);
  return { sent: pnPosted(from), logs: r.logs };
}

test('面板目录：组件读取进程启动时附带的目录；目录变化时调用回调并更新读取值；已卸载的组件不调用', async () => {
  const r = await pnStart([pnComp('a', []), pnComp('b', [])]);
  assert.deepEqual(r.logs, ['t.pn-a panels a.clock', 't.pn-b panels a.clock']);
  assert.deepEqual(r.sent, []);
  const next = [panelInfo('a.clock'), panelInfo('a.notes')];
  assert.deepEqual(logsOf(() => send({ t: 'pnList', panels: next })), ['t.pn-a list a.clock,a.notes now 2', 't.pn-b list a.clock,a.notes now 2']);
  await apply([pnComp('b', [])]);
  assert.deepEqual(logsOf(() => send({ t: 'pnList', panels: BOOT_PANELS })), ['t.pn-b list a.clock now 1']);
  // 之后加载的组件读到的是最新的目录
  assert.deepEqual((await apply([pnComp('b', []), pnComp('a', [])])).logs, ['t.pn-a panels a.clock']);
});

test('面板页面：打开页面时发送 pnOpen(附带组件 id，显示方式默认离屏)；宿主发来的大小和状态按组件和面板投递，记录在把手上并调用回调', async () => {
  const r = await pnStart([pnComp('a', [['a.clock'], ['a.notes', 'window']])]);
  assert.deepEqual(r.sent, [
    { t: 'pnOpen', component: 't.pn-a', id: 'a.clock', mode: 'frames' },
    { t: 'pnOpen', component: 't.pn-a', id: 'a.notes', mode: 'window' },
  ]);
  assert.deepEqual(logsOf(() => pn('t.pn-a', 'id')), ['t.pn-a feed a.clock 0x0 loading', 't.pn-a feed a.notes 0x0 loading']);
  assert.deepEqual(logsOf(() => {
    send({ t: 'pnSize', component: 't.pn-a', id: 'a.clock', width: 960, height: 400 });
    send({ t: 'pnState', component: 't.pn-a', id: 'a.clock', state: 'ready' });
    send({ t: 'pnState', component: 't.pn-a', id: 'a.notes', state: 'failed', detail: 'no such panel' });
    // 未知面板、其他组件的、未指定组件的：不投递
    send({ t: 'pnSize', component: 't.pn-a', id: 'a.none', width: 1, height: 1 });
    send({ t: 'pnState', component: 't.pn-a', id: 'a.none', state: 'ready' });
    send({ t: 'pnSize', component: 't.pn-b', id: 'a.clock', width: 2, height: 2 });
    send({ t: 'pnState', component: '', id: 'a.clock', state: 'failed', detail: 'bad request' });
  }), [
    't.pn-a size a.clock 960x400 feed 960x400',
    't.pn-a state a.clock ready - feed ready',
    't.pn-a state a.notes failed no such panel feed failed',
  ]);
});

test('面板页面：收到的帧交由帧回调处理，句柄由组件自行关闭；宿主丢弃的帧调用 onDrop；把手上的操作发送为对应的消息(均附带组件 id)', async t => {
  const closes = recordCloses(t);
  await pnStart([pnComp('a', [['a.clock']])]);
  let at = posted.length;
  assert.deepEqual(logsOf(() => {
    send(pnFrame('t.pn-a', 'a.clock', 3, '18446744073709551615'));
    send({ t: 'pnDrop', component: 't.pn-a', id: 'a.clock', seq: 2 });
    send({ t: 'pnDrop', component: 't.pn-a', id: 'a.none', seq: 2 });
    send({ t: 'pnDrop', component: 't.pn-b', id: 'a.clock', seq: 2 });
  }), ['t.pn-a frame a.clock #3 bigint 18446744073709551615 960x400', 't.pn-a drop a.clock #2']);
  assert.deepEqual([pnPosted(at), closes], [[], []]);
  at = posted.length;
  pn('t.pn-a', 'release', 3);
  pn('t.pn-a', 'input', { kind: 'move', x: 10, y: 20, held: true });
  pn('t.pn-a', 'paint', false);
  pn('t.pn-a', 'fps', 15);
  assert.deepEqual(pnPosted(at), [
    { t: 'pnRelease', component: 't.pn-a', id: 'a.clock', seq: 3 },
    { t: 'pnInput', component: 't.pn-a', id: 'a.clock', event: { kind: 'move', x: 10, y: 20, held: true } },
    { t: 'pnPaint', component: 't.pn-a', id: 'a.clock', on: false },
    { t: 'pnFps', component: 't.pn-a', id: 'a.clock', fps: 15 },
  ]);
});

test('面板页面：未登记帧回调的页面、关闭后到达的帧、未知面板或组件的帧，关闭句柄后返回 pnRelease(附带帧所标明的组件)', async t => {
  const closes = recordCloses(t);
  await pnStart([pnComp('a', [['a.clock']], false), pnComp('b', [['a.notes']])]);
  let at = posted.length;
  send(pnFrame('t.pn-a', 'a.clock', 1, '1234'));
  assert.deepEqual(closes, [{ handle: 1234n, at }]);
  assert.deepEqual(pnPosted(at), [{ t: 'pnRelease', component: 't.pn-a', id: 'a.clock', seq: 1 }]);
  // 关掉页面：发一次 pnClose(不保留)，之后把手上的操作都不发
  at = posted.length;
  pn('t.pn-b', 'close');
  pn('t.pn-b', 'close');
  pn('t.pn-b', 'release', 1);
  pn('t.pn-b', 'input', { kind: 'leave' });
  pn('t.pn-b', 'paint', true);
  pn('t.pn-b', 'fps', 30);
  assert.deepEqual(pnPosted(at), [{ t: 'pnClose', component: 't.pn-b', id: 'a.notes', linger: false }]);
  at = posted.length;
  closes.length = 0;
  const logs = logsOf(() => {
    send(pnFrame('t.pn-b', 'a.notes', 7, '55'));
    send(pnFrame('t.pn-b', 'a.none', 8, '56'));
    send(pnFrame('t.pn-b', 'a.clock', 9, '57'));
    send({ t: 'pnState', component: 't.pn-b', id: 'a.notes', state: 'gone' });
  });
  assert.deepEqual(logs, []);
  assert.deepEqual(pnPosted(at), [
    { t: 'pnRelease', component: 't.pn-b', id: 'a.notes', seq: 7 },
    { t: 'pnRelease', component: 't.pn-b', id: 'a.none', seq: 8 },
    { t: 'pnRelease', component: 't.pn-b', id: 'a.clock', seq: 9 },
  ]);
  // 每个句柄都在回它的 pnRelease 之前关
  assert.deepEqual(closes, [{ handle: 55n, at }, { handle: 56n, at: at + 1 }, { handle: 57n, at: at + 2 }]);
});

test('面板页面：关闭句柄出错时仍返回 pnRelease，同一错误仅记录一次日志', async t => {
  onClose(t, () => { throw new Error('no kernel32'); });
  await pnStart([pnComp('a', [['a.clock']], false)]);
  const at = posted.length;
  send(pnFrame('t.pn-a', 'a.clock', 1, '1'));
  send(pnFrame('t.pn-a', 'a.clock', 2, '2'));
  assert.deepEqual(pnPosted(at), [
    { t: 'pnRelease', component: 't.pn-a', id: 'a.clock', seq: 1 },
    { t: 'pnRelease', component: 't.pn-a', id: 'a.clock', seq: 2 },
  ]);
  assert.deepEqual(posted.slice(at).filter(m => m.t === 'log'), [{ t: 'log', component: '', text: 'panel frame: no kernel32', level: 'error' }]);
});

test('面板页面：组件卸载时释放其打开的页面(pnClose 附带 linger，页面由宿主保留)；已自行关闭的不再发送', async () => {
  await pnStart([pnComp('a', [['a.clock'], ['a.notes']]), pnComp('b', [['a.todo']])]);
  pn('t.pn-a', 'close');
  const at = posted.length;
  await apply([]);
  assert.deepEqual(pnPosted(at), [{ t: 'pnClose', component: 't.pn-b', id: 'a.todo', linger: true }]);
  // 卸载时仍打开的页面：按打开的相反顺序释放
  await pnStart([pnComp('a', [['a.clock'], ['a.notes']])]);
  const from = posted.length;
  await apply([]);
  assert.deepEqual(pnPosted(from), [
    { t: 'pnClose', component: 't.pn-a', id: 'a.notes', linger: true },
    { t: 'pnClose', component: 't.pn-a', id: 'a.clock', linger: true },
  ]);
});

test('面板页面：帧回调出错记在开页面的组件名下，不影响之后的帧', async t => {
  recordCloses(t);
  await pnStart([pnComp('a', [['a.clock']])]);
  pn('t.pn-a', 'throw');
  const at = posted.length;
  send(pnFrame('t.pn-a', 'a.clock', 1, '9'));
  const error = posted[at];
  assert.ok(error?.t === 'exception' && error.component === 't.pn-a');
  assert.match(error.stack, /bad frame/);
  assert.deepEqual(posted.slice(at + 1), [{ t: 'log', component: 't.pn-a', text: 'panel frame: bad frame', level: 'error' }]);
});

test('面板页面：同一进程的两个组件打开同一面板时分别记录——宿主消息按组件投递，被拒绝的组件关闭自身的把手，不影响另一组件的页面', async t => {
  recordCloses(t);
  const r = await pnStart([pnComp('a', [['a.clock']]), pnComp('b', [['a.clock', 'window']])]);
  assert.deepEqual(r.sent, [
    { t: 'pnOpen', component: 't.pn-a', id: 'a.clock', mode: 'frames' },
    { t: 'pnOpen', component: 't.pn-b', id: 'a.clock', mode: 'window' },
  ]);
  // 后打开的被拒绝：仅其收到 failed；帧仍交给先打开的组件
  assert.deepEqual(logsOf(() => {
    send({ t: 'pnState', component: 't.pn-b', id: 'a.clock', state: 'failed', detail: 'not the active display' });
    send(pnFrame('t.pn-a', 'a.clock', 1, '11'));
  }), ['t.pn-b state a.clock failed not the active display feed failed', 't.pn-a frame a.clock #1 bigint 11 960x400']);
  assert.deepEqual(logsOf(() => pn('t.pn-a', 'id')), ['t.pn-a feed a.clock 0x0 loading']);
  // 被拒绝的组件关闭自身的把手：发送的 pnClose 标明其自身(宿主按收帧方核对，不会关闭另一组件的页面)
  let at = posted.length;
  pn('t.pn-b', 'close');
  assert.deepEqual(pnPosted(at), [{ t: 'pnClose', component: 't.pn-b', id: 'a.clock', linger: false }]);
  // 先打开的把手仍可正常使用
  at = posted.length;
  pn('t.pn-a', 'release', 1);
  pn('t.pn-a', 'paint', false);
  assert.deepEqual(pnPosted(at), [
    { t: 'pnRelease', component: 't.pn-a', id: 'a.clock', seq: 1 },
    { t: 'pnPaint', component: 't.pn-a', id: 'a.clock', on: false },
  ]);
  // 后打开的组件卸载：不释放先打开的页面
  at = posted.length;
  await apply([pnComp('a', [['a.clock']])]);
  assert.deepEqual(pnPosted(at), []);
  pn('t.pn-a', 'close');
  assert.deepEqual(pnPosted(at), [{ t: 'pnClose', component: 't.pn-a', id: 'a.clock', linger: false }]);
});

test('面板页面：自行关闭的页面不保留在组件占用的资源中(反复开关不会累积)', () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'component-host', 'pages.ts'), 'utf8');
  assert.match(source, /const held = owner\.hold\(\(\) => close\(true\)\);/);
  assert.match(source, /close: \(\) => \{\n\s+close\(false\);\n\s+held\.forget\(\);\n\s+\},/);
});

// 等待服务的组件：inject 中声明两个服务，均可用后才启动；提供服务的组件：提供设置中 name 指定的服务
const WAIT_PLUGIN = `export default {
  name: 'waits',
  inject: ['clock-svc', 'other-svc'],
  apply(ctx) { ctx.log('applied'); },
};
`;
const PROVIDE_PLUGIN = `export default {
  name: 'provides',
  apply(ctx) {
    ctx.provide(ctx.config.name, {});
    ctx.log('provided ' + ctx.config.name);
  },
};
`;
fs.writeFileSync(path.join(dir, 'wait.mjs'), WAIT_PLUGIN);
fs.writeFileSync(path.join(dir, 'provide.mjs'), PROVIDE_PLUGIN);
const waitComp: HostComponent = { id: 't.wait', file: path.join(dir, 'wait.mjs'), mtime: 1, requires: {}, config: {}, exposed: {} };
const provideComp = (name: string): HostComponent => ({ id: `t.${name}`, file: path.join(dir, 'provide.mjs'), mtime: 1, requires: {}, config: { name }, exposed: {} });
const WAIT_MS = 5000;   // 组件加载之后过这么久还在等服务才记日志(毫秒)

// 等待排队的 promise 依次完成：最多等待 turns 轮事件循环，done() 为真时停止
async function turnsUntil(done: () => boolean, turns = 50): Promise<void> {
  for (let i = 0; i < turns && !done(); i++) await new Promise(resolve => setImmediate(resolve));
}

test('等服务的组件：不阻塞后续组件；5 秒后为每个仍在等待的服务记录一行日志；服务均可用后自动启动', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await start([waitComp, comp('a')]);
  // 等待中的组件未启动，排在其后的组件正常加载
  assert.deepEqual([r.loaded, r.logs], [['t.wait', 't.a'], ['t.a load 1']]);
  let at = posted.length;
  t.mock.timers.tick(WAIT_MS - 1);
  assert.deepEqual(posted.slice(at), []);
  t.mock.timers.tick(1);
  assert.deepEqual(posted.slice(at), [
    { t: 'log', component: 't.wait', text: 'waiting for service: clock-svc', level: 'warn' },
    { t: 'log', component: 't.wait', text: 'waiting for service: other-svc', level: 'warn' },
  ]);
  // 只记一次
  at = posted.length;
  t.mock.timers.tick(WAIT_MS * 3);
  assert.deepEqual(posted.slice(at), []);
  // 仅一个服务可用时不启动；两个服务均可用后自动启动，无需重新加载
  const one = await apply([waitComp, comp('a'), provideComp('clock-svc')]);
  assert.deepEqual([one.loaded, one.logs], [['t.clock-svc'], ['t.clock-svc provided clock-svc']]);
  at = posted.length;
  const both = await apply([waitComp, comp('a'), provideComp('clock-svc'), provideComp('other-svc')]);
  assert.deepEqual(both.loaded, ['t.other-svc']);
  await turnsUntil(() => lines(posted.slice(at)).includes('t.wait applied'));
  assert.ok(lines(posted.slice(at)).includes('t.wait applied'));
});

test('等服务的组件：5 秒内服务有了、或者组件卸载了，都不记日志', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await start([waitComp]);
  t.mock.timers.tick(WAIT_MS - 1);
  let at = posted.length;
  await apply([waitComp, provideComp('clock-svc'), provideComp('other-svc')]);
  await turnsUntil(() => lines(posted.slice(at)).includes('t.wait applied'));
  at = posted.length;
  t.mock.timers.tick(WAIT_MS);
  assert.deepEqual(posted.slice(at), []);
  // 等待期间卸载
  await start([waitComp]);
  await apply([]);
  at = posted.length;
  t.mock.timers.tick(WAIT_MS * 2);
  assert.deepEqual(posted.slice(at), []);
});

// ---- 画布页面(ctx.canvas) ----

// 开画布页面的组件：设置的 open 是要开的 [入口, 宽高倍数帧率]，frames 为 true 的登记帧回调；
// 收到的大小、状态、丢弃的帧和帧均写入日志。总线的 cv 频道指定本组件 id 时执行相应操作
const CV_PLUGIN = `export default {
  name: 'cv-probe',
  apply(ctx) {
    const feeds = ctx.config.open.map(([entry, options]) => {
      const feed = ctx.canvas.open(entry, options);
      feed.onSize((w, h) => ctx.log('size ' + feed.id + ' ' + w + 'x' + h + ' feed ' + feed.width + 'x' + feed.height));
      feed.onState((s, d) => ctx.log('state ' + feed.id + ' ' + s + ' ' + (d ?? '-') + ' feed ' + feed.state));
      feed.onDrop(seq => ctx.log('drop ' + feed.id + ' #' + seq));
      if (ctx.config.frames === true) feed.onFrame(f => ctx.log('frame ' + feed.id + ' #' + f.seq + ' ' + f.handle + ' ' + f.width + 'x' + f.height));
      return feed;
    });
    ctx.bus.on('cv', ({ who, op, arg }) => {
      if (who !== ctx.id) return;
      for (const feed of feeds) {
        if (op === 'close') feed.close();
        if (op === 'release') feed.release(arg);
        if (op === 'resize') feed.resize(arg[0], arg[1]);
        if (op === 'repaint') ctx.log('repaint ' + feed.id + ' ' + feed.repaint());
        if (op === 'paint') feed.setPainting(arg);
        if (op === 'fps') feed.setFrameRate(arg);
        if (op === 'id') ctx.log('feed ' + feed.id + ' ' + feed.width + 'x' + feed.height + ' ' + feed.state);
      }
    });
  },
};
`;
for (const name of ['cv-a', 'cv-b']) fs.writeFileSync(path.join(dir, `${name}.mjs`), CV_PLUGIN);

const SHEET_SHAPE = { width: 640, height: 360, scale: 1.5, fps: 24 };
const cvComp = (name: string, open: [string, object][], frames = true): HostComponent => ({ id: `t.cv-${name}`, file: path.join(dir, `cv-${name}.mjs`), mtime: 1, requires: {}, config: { open, frames }, exposed: {} });
// 经总线让一个组件对它开的画布页面做一件事
const cv = (who: string, op: string, arg?: unknown): void => send({ t: 'bus', channel: 'cv', data: { who, op, arg } });

test('画布页面：打开页面时发送 pnCanvas(附带组件 id、入口、宽高、倍数、帧率)，把手的 id 为「组件 id/入口」；宿主发来的大小、状态、帧、丢弃的帧按组件和页面 id 投递', async t => {
  const closes = recordCloses(t);
  const r = await pnStart([cvComp('a', [['canvas.js', SHEET_SHAPE], ['sheets/big.js', { width: 800, height: 600, scale: 1, fps: 60 }]]), cvComp('b', [['canvas.js', SHEET_SHAPE]])]);
  assert.deepEqual(r.sent, [
    { t: 'pnCanvas', component: 't.cv-a', entry: 'canvas.js', width: 640, height: 360, scale: 1.5, fps: 24 },
    { t: 'pnCanvas', component: 't.cv-a', entry: 'sheets/big.js', width: 800, height: 600, scale: 1, fps: 60 },
    { t: 'pnCanvas', component: 't.cv-b', entry: 'canvas.js', width: 640, height: 360, scale: 1.5, fps: 24 },
  ]);
  assert.deepEqual(logsOf(() => cv('t.cv-a', 'id')), ['t.cv-a feed t.cv-a/canvas.js 0x0 loading', 't.cv-a feed t.cv-a/sheets/big.js 0x0 loading']);
  const at = posted.length;
  assert.deepEqual(logsOf(() => {
    send({ t: 'pnSize', component: 't.cv-a', id: 't.cv-a/canvas.js', width: 960, height: 540 });
    send({ t: 'pnState', component: 't.cv-a', id: 't.cv-a/canvas.js', state: 'ready' });
    send({ t: 'pnState', component: 't.cv-a', id: 't.cv-a/sheets/big.js', state: 'failed', detail: 'no such entry' });
    send(pnFrame('t.cv-a', 't.cv-a/canvas.js', 3, '77'));
    send({ t: 'pnDrop', component: 't.cv-a', id: 't.cv-a/canvas.js', seq: 2 });
    // 别的组件的页面、不认识的页面：不送
    send({ t: 'pnSize', component: 't.cv-b', id: 't.cv-a/canvas.js', width: 1, height: 1 });
    send({ t: 'pnState', component: 't.cv-a', id: 't.cv-a/none.js', state: 'ready' });
  }), [
    't.cv-a size t.cv-a/canvas.js 960x540 feed 960x540',
    't.cv-a state t.cv-a/canvas.js ready - feed ready',
    't.cv-a state t.cv-a/sheets/big.js failed no such entry feed failed',
    't.cv-a frame t.cv-a/canvas.js #3 77 960x400',
    't.cv-a drop t.cv-a/canvas.js #2',
  ]);
  assert.deepEqual([pnPosted(at), closes], [[], []]);
});

test('画布页面：把手上的操作发成对应的消息，resize 发 pnResize；没登记帧回调的帧关掉句柄后回 pnRelease；close 发不保留的 pnClose，之后的操作不发；组件卸载时发保留的 pnClose', async t => {
  const closes = recordCloses(t);
  await pnStart([cvComp('a', [['canvas.js', SHEET_SHAPE]], false), cvComp('b', [['canvas.js', SHEET_SHAPE], ['second.js', SHEET_SHAPE]])]);
  let at = posted.length;
  cv('t.cv-a', 'resize', [800, 450]);
  cv('t.cv-a', 'paint', false);
  cv('t.cv-a', 'fps', 10);
  cv('t.cv-a', 'release', 4);
  assert.deepEqual(pnPosted(at), [
    { t: 'pnResize', component: 't.cv-a', id: 't.cv-a/canvas.js', width: 800, height: 450 },
    { t: 'pnPaint', component: 't.cv-a', id: 't.cv-a/canvas.js', on: false },
    { t: 'pnFps', component: 't.cv-a', id: 't.cv-a/canvas.js', fps: 10 },
    { t: 'pnRelease', component: 't.cv-a', id: 't.cv-a/canvas.js', seq: 4 },
  ]);
  // 未登记帧回调：进程关闭句柄并归还帧
  at = posted.length;
  send(pnFrame('t.cv-a', 't.cv-a/canvas.js', 1, '1234'));
  assert.deepEqual(closes, [{ handle: 1234n, at }]);
  assert.deepEqual(pnPosted(at), [{ t: 'pnRelease', component: 't.cv-a', id: 't.cv-a/canvas.js', seq: 1 }]);
  // 关掉：发一次 pnClose(不保留)，之后把手上的操作都不发，宿主的消息也不再送到
  at = posted.length;
  cv('t.cv-a', 'close');
  cv('t.cv-a', 'close');
  cv('t.cv-a', 'resize', [900, 500]);
  cv('t.cv-a', 'release', 1);
  cv('t.cv-a', 'paint', true);
  assert.deepEqual(pnPosted(at), [{ t: 'pnClose', component: 't.cv-a', id: 't.cv-a/canvas.js', linger: false }]);
  assert.deepEqual(logsOf(() => send({ t: 'pnState', component: 't.cv-a', id: 't.cv-a/canvas.js', state: 'gone' })), []);
  // 卸载：已自行关闭的不发送，仍打开的按打开的相反顺序释放(页面由宿主保留)
  at = posted.length;
  await apply([]);
  assert.deepEqual(pnPosted(at), [
    { t: 'pnClose', component: 't.cv-b', id: 't.cv-b/second.js', linger: true },
    { t: 'pnClose', component: 't.cv-b', id: 't.cv-b/canvas.js', linger: true },
  ]);
});

test('画布页面的重画请求：每次发 pnRepaint 并返回编号，编号逐次递增、各页不重复；把手关闭后不发', async () => {
  await pnStart([cvComp('a', [['canvas.js', SHEET_SHAPE], ['second.js', SHEET_SHAPE]])]);
  // 组件各次请求返回的编号、同时发出的消息
  const ask = (): { given: number[]; asked: FromProcess[] } => {
    const at = posted.length;
    const given = logsOf(() => cv('t.cv-a', 'repaint')).map(text => Number(text.split(' ').at(-1)));
    return { given, asked: pnPosted(at) };
  };
  const first = ask();
  const [one = 0, two = 0] = first.given;
  assert.ok(one > 0 && two > one);
  assert.deepEqual(first.asked, [
    { t: 'pnRepaint', component: 't.cv-a', id: 't.cv-a/canvas.js', request: one },
    { t: 'pnRepaint', component: 't.cv-a', id: 't.cv-a/second.js', request: two },
  ]);
  // 组件重新加载、重新打开页面后，编号仍大于之前的
  await apply([]);
  await apply([cvComp('a', [['canvas.js', SHEET_SHAPE]])]);
  const [again = 0] = ask().given;
  assert.ok(again > two);
  cv('t.cv-a', 'close');
  assert.deepEqual(ask().asked, []);
});

// ---- 虚拟麦克风(ctx.virtualMic) ----

// 使用虚拟麦克风的组件：加载时把读到的状态写入日志，状态变化时同样写入(附带把手上读到的是否为同一份)；
// 设置中 clip 为数值时加载时即开始该段；把手记录在 globalThis.micHandles 中，由测试直接调用
const VM_PLUGIN = `export default {
  name: 'vm-probe',
  apply(ctx) {
    ctx.log('state ' + JSON.stringify(ctx.virtualMic.state));
    ctx.virtualMic.watch(s => ctx.log('watch ' + JSON.stringify(s) + ' ' + (ctx.virtualMic.state === s)));
    (globalThis.micHandles ??= {})[ctx.id] = ctx.virtualMic;
    if (typeof ctx.config.clip === 'number') void ctx.virtualMic.begin(ctx.config.clip, 0);
  },
};
`;
for (const name of ['vm-a', 'vm-b']) fs.writeFileSync(path.join(dir, `${name}.mjs`), VM_PLUGIN);
const vmComp = (name: string, config: Record<string, unknown> = {}): HostComponent => ({ id: `t.${name}`, file: path.join(dir, `${name}.mjs`), mtime: 1, requires: {}, config, exposed: {} });

// 组件最近一次加载时拿到的 ctx.virtualMic
function micOf(id: string): VirtualMicService {
  const all = (globalThis as unknown as { micHandles?: Record<string, VirtualMicService> }).micHandles;
  return all?.[id] ?? assert.fail(`${id} 未加载过`);
}

// 第 from 条起组件进程发出的虚拟麦克风消息
const vmPosted = (from: number): FromProcess[] => posted.slice(from).filter(m => m.t.startsWith('vm'));

// 宿主推来的虚拟麦克风状态：一支麦克风，capturing 为是否有程序在录音
const mics = (capturing: boolean): VirtualMicState => ({ mics: [{ index: 0, name: 'Test Mic', ready: true, capturing }] });

// 虚拟麦克风消息写成「类型 组件 片段」，vmBegin 附带麦克风，vmForget 只有组件
const vmShown = (list: readonly FromProcess[]): unknown[][] => list.flatMap(m => {
  if (m.t === 'vmBegin') return [[m.t, m.component, m.clip, m.mic]];
  if (m.t === 'vmForget') return [[m.t, m.component]];
  return m.t === 'vmAudio' || m.t === 'vmEnd' || m.t === 'vmCancel' ? [[m.t, m.component, m.clip]] : [];
});

test('虚拟麦克风：宿主告知之前 state 为 null；vmState 到达后组件读取最新的一份并调用每个组件的回调；已取消的、已卸载组件的回调不调用，重载的组件读取最新的一份', async () => {
  const first = await start([vmComp('vm-a'), vmComp('vm-b')]);
  assert.deepEqual(first.logs, ['t.vm-a state null', 't.vm-b state null']);
  const on = mics(true);
  const text = JSON.stringify(on);
  assert.deepEqual(logsOf(() => send({ t: 'vmState', state: on })), [`t.vm-a watch ${text} true`, `t.vm-b watch ${text} true`]);
  assert.deepEqual([micOf('t.vm-a').state, micOf('t.vm-b').state], [on, on]);
  // watch 返回的取消函数：取消后不调用
  const heard: boolean[] = [];
  const stop = micOf('t.vm-a').watch(s => heard.push(s.mics[0]?.capturing === true));
  send({ t: 'vmState', state: mics(false) });
  stop();
  send({ t: 'vmState', state: on });
  assert.deepEqual(heard, [false]);
  // vm-a 卸载、vm-b 重载：重载的组件读取最新的一份；之后仅调用新加载那一份的回调
  micOf('t.vm-b').watch(() => heard.push(true));
  const r = await apply([vmComp('vm-b', { n: 1 })]);
  assert.deepEqual(r.logs, [`t.vm-b state ${text}`]);
  const off = mics(false);
  assert.deepEqual(logsOf(() => send({ t: 'vmState', state: off })), [`t.vm-b watch ${JSON.stringify(off)} true`]);
  assert.deepEqual(heard, [false]);
});

test('虚拟麦克风：begin 发送 vmBegin(附带组件 id、req，参数原样)并等待宿主答复；答复为 true 才算收下，其他值和错误均算未收下', async () => {
  await start([vmComp('vm-a'), vmComp('vm-b')]);
  const at = posted.length;
  const answers = [
    micOf('t.vm-a').begin(1, 0), micOf('t.vm-b').begin(1, 2), micOf('t.vm-a').begin(2, 0), micOf('t.vm-a').begin(-1.5, 9), micOf('t.vm-b').begin(3, 0),
  ];
  const asked = vmPosted(at).flatMap(m => (m.t === 'vmBegin' ? [m] : []));
  assert.equal(asked.length, vmPosted(at).length);
  assert.deepEqual(asked.map(m => [m.component, m.clip, m.mic, typeof m.req]), [
    ['t.vm-a', 1, 0, 'number'], ['t.vm-b', 1, 2, 'number'], ['t.vm-a', 2, 0, 'number'], ['t.vm-a', -1.5, 9, 'number'], ['t.vm-b', 3, 0, 'number'],
  ]);
  const reqs = asked.map(m => m.req);
  assert.equal(new Set(reqs).size, reqs.length);
  // 答复的先后与发送的不同：按 req 各自对应
  send({ t: 'reply', req: reqs[1] ?? -1, value: false });
  send({ t: 'reply', req: reqs[0] ?? -1, value: true });
  send({ t: 'reply', req: reqs[2] ?? -1, value: 1 });
  send({ t: 'reply', req: reqs[3] ?? -1, value: null, error: 'bad clip' });
  send({ t: 'reply', req: reqs[4] ?? -1, value: 'true' });
  assert.deepEqual(await Promise.all(answers), [true, false, false, false, false]);
});

test('虚拟麦克风：audio 把该块的字节复制到长度恰好的 Uint8Array 中发送(视图仅取其自身那一段)；非二进制数据不发送；end、cancel 附带组件 id 发送', async () => {
  await start([vmComp('vm-a')]);
  const mic = micOf('t.vm-a');
  const at = posted.length;
  const big = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  // Uint8Array 的一段、其他类型的视图、DataView、ArrayBuffer、共用一大块内存的 Buffer、空的(由宿主收窄)
  const binary: unknown[] = [big.subarray(2, 6), new Int16Array([1, -2]), new DataView(big.buffer, 7, 2), new Uint8Array([5, 6]).buffer, Buffer.from([10, 11]), new Uint8Array(0)];
  for (const pcm of binary) mic.audio(7, pcm as Uint8Array);
  for (const pcm of ['ab', [1, 2], null, undefined, { length: 2 }, 3]) mic.audio(7, pcm as unknown as Uint8Array);
  mic.end(7);
  mic.cancel(8);
  // 每条消息：类型、组件、片段，采样写成「构造函数 起点 底层缓冲区的字节数 内容」
  const shown = vmPosted(at).map(m => (m.t === 'vmAudio' ? [m.t, m.component, m.clip, m.pcm.constructor.name, m.pcm.byteOffset, m.pcm.buffer.byteLength, [...m.pcm]] : m));
  assert.deepEqual(shown, [
    ['vmAudio', 't.vm-a', 7, 'Uint8Array', 0, 4, [2, 3, 4, 5]],
    ['vmAudio', 't.vm-a', 7, 'Uint8Array', 0, 4, [1, 0, 254, 255]],
    ['vmAudio', 't.vm-a', 7, 'Uint8Array', 0, 2, [7, 8]],
    ['vmAudio', 't.vm-a', 7, 'Uint8Array', 0, 2, [5, 6]],
    ['vmAudio', 't.vm-a', 7, 'Uint8Array', 0, 2, [10, 11]],
    ['vmAudio', 't.vm-a', 7, 'Uint8Array', 0, 0, []],
    { t: 'vmEnd', component: 't.vm-a', clip: 7 },
    { t: 'vmCancel', component: 't.vm-a', clip: 8 },
  ]);
});

test('虚拟麦克风：组件卸载后其把手不再发送消息，begin 得到 false；重新加载的那一份正常发送', async () => {
  await start([vmComp('vm-a')]);
  const old = micOf('t.vm-a');
  await apply([vmComp('vm-a', { n: 1 })]);
  const fresh = micOf('t.vm-a');
  assert.notEqual(old, fresh);
  const at = posted.length;
  old.audio(1, new Uint8Array(2));
  old.end(1);
  old.cancel(1);
  assert.equal(await old.begin(1, 0), false);
  assert.deepEqual(vmPosted(at), []);
  fresh.end(1);
  assert.deepEqual(vmPosted(at), [{ t: 'vmEnd', component: 't.vm-a', clip: 1 }]);
});

test('虚拟麦克风：调用过 begin 的组件卸载时发送一条 vmForget，排在其先前发送的消息之后、重新加载那一份发送的消息之前；未调用过的不发送；答复在卸载后才到达的 begin 得到 false', async () => {
  await start([vmComp('vm-a'), vmComp('vm-b')]);
  const old = micOf('t.vm-a');
  const at = posted.length;
  const late = old.begin(3, 0);
  const early = old.begin(1, 0);
  old.audio(1, new Uint8Array([1, 2]));
  old.end(1);
  // 仅调用过 end、cancel 的 vm-b 不算使用过
  micOf('t.vm-b').end(4);
  micOf('t.vm-b').cancel(4);
  const reqs = vmPosted(at).flatMap(m => (m.t === 'vmBegin' ? [m.req] : []));
  send({ t: 'reply', req: reqs[1] ?? -1, value: true });
  assert.equal(await early, true);
  // vm-a 重新加载(新的一份加载时即开始第 1 段)；vm-b 同样重新加载
  await apply([vmComp('vm-a', { clip: 1 }), vmComp('vm-b', { n: 1 })]);
  assert.deepEqual(vmShown(vmPosted(at)), [
    ['vmBegin', 't.vm-a', 3, 0], ['vmBegin', 't.vm-a', 1, 0], ['vmAudio', 't.vm-a', 1], ['vmEnd', 't.vm-a', 1],
    ['vmEnd', 't.vm-b', 4], ['vmCancel', 't.vm-b', 4],
    // 卸载
    ['vmForget', 't.vm-a'],
    // 重新加载的那一份
    ['vmBegin', 't.vm-a', 1, 0],
  ]);
  send({ t: 'reply', req: reqs[0] ?? -1, value: true });
  assert.equal(await late, false);
});

test('虚拟麦克风：组件从列表中移除时同样发送 vmForget；无法传递的采样(底层缓冲区已转走)不发送、不抛出', async () => {
  await start([vmComp('vm-a')]);
  const mic = micOf('t.vm-a');
  void mic.begin(1, 0);
  const gone = new Uint8Array(8);
  structuredClone(gone.buffer, { transfer: [gone.buffer] });
  const at = posted.length;
  mic.audio(1, gone);
  mic.audio(1, gone.buffer as unknown as Uint8Array);
  assert.deepEqual(vmPosted(at), []);
  await apply([]);
  assert.deepEqual(vmShown(vmPosted(at)), [['vmForget', 't.vm-a']]);
});

test('虚拟麦克风：进程停止时调用过 begin 的组件各发送一条 vmForget，均在 stopped 之前', async () => {
  await start([vmComp('vm-a'), vmComp('vm-b', { clip: 2 })]);
  void micOf('t.vm-a').begin(1, 0);
  const at = posted.length;
  send({ t: 'stop' });
  const end = await seen(m => m.t === 'stopped', at);
  assert.deepEqual(vmShown(posted.slice(at, end)).sort(), [['vmForget', 't.vm-a'], ['vmForget', 't.vm-b']]);
  assert.deepEqual(vmPosted(end), []);
});
