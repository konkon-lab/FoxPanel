import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Context, type Plugin } from 'cordis';
import type { DiagnosticsService } from '@konkon-lab/foxpanel-sdk';
import { postBeat, startBeats, type Beat } from '../components/telemetry/src/beat.ts';
import { deviceId, parseMachineGuid, randomDevice, readMachineGuid } from '../components/telemetry/src/device.ts';
import { ENDPOINT } from '../components/telemetry/src/endpoint.ts';
import { telemetry, type TelemetryDeps } from '../components/telemetry/src/main.ts';
import { readState, whyOff, type Gate, type TelemetryState } from '../components/telemetry/src/state.ts';
import { appInfo } from './component-context.ts';
import { withSystemRoot } from './system-root.ts';

const EVERY_MS = 10 * 60_000;
const GUID = '6f9619ff-8b86-d011-b42d-00c04fc964ff';
const REG_OUT = `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ${GUID.toUpperCase()}\r\n\r\n`;
const URL = 'https://t.example/track';

test('MachineGuid：没有环境变量 SystemRoot 时按读不到处理', async t => {
  withSystemRoot(t, undefined);
  assert.equal(await readMachineGuid(), null);
});

test('设备标识：从 reg query 的输出里取 MachineGuid，加前缀取 sha256；随机的标识一样长', () => {
  assert.equal(parseMachineGuid(REG_OUT), GUID);
  assert.equal(parseMachineGuid('ERROR: The system was unable to find the specified registry key or value.'), null);
  const id = deviceId(GUID);
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(id, deviceId(GUID));
  // 和直接对 MachineGuid 取 sha256 的值不同
  assert.notEqual(id, crypto.createHash('sha256').update(GUID).digest('hex'));
  assert.notEqual(id, deviceId('00000000-0000-0000-0000-000000000000'));
  assert.match(randomDevice(), /^[0-9a-f]{64}$/);
  assert.notEqual(randomDevice(), randomDevice());
});

test('发送条件：无接收地址、从源码启动、环境变量禁用、设置中关闭时不发送，并按此顺序给出原因', () => {
  const ok: Gate = { endpoint: URL, packaged: true, env: {}, enabled: true };
  assert.equal(whyOff(ok), null);
  assert.equal(whyOff({ ...ok, enabled: false }), 'disabled');
  assert.equal(whyOff({ ...ok, enabled: false, env: { FOXPANEL_NO_TELEMETRY: '1' } }), 'env');
  assert.equal(whyOff({ ...ok, env: { DO_NOT_TRACK: 'true' } }), 'env');
  assert.equal(whyOff({ ...ok, packaged: false, env: { DO_NOT_TRACK: '1' } }), 'dev');
  assert.equal(whyOff({ ...ok, endpoint: '', packaged: false }), 'unconfigured');
  // 未设置、为空、0、false 的环境变量不视为禁用
  for (const v of [undefined, '', '0', 'false', 'FALSE']) assert.equal(whyOff({ ...ok, env: { FOXPANEL_NO_TELEMETRY: v, DO_NOT_TRACK: v } }), null);
});

test('接收地址：为空，或为一个 https 地址', () => {
  const endpoint: string = ENDPOINT;
  assert.ok(endpoint === '' || (endpoint.startsWith('https://') && globalThis.URL.canParse(endpoint)), endpoint);
});

test('状态的收窄：缺少字段、无法识别的停发原因、无效的心跳间隔均使整份不采用', () => {
  const s: TelemetryState = { device: 'd', session: 's', heartbeatMinutes: 10, off: 'dev' };
  for (const good of [s, { ...s, off: null }, { ...s, heartbeatMinutes: 1 }, { ...s, heartbeatMinutes: 15 }]) assert.deepEqual(readState(good), good);
  const { off, ...unsaid } = s;
  assert.equal(off, 'dev');
  for (const bad of [null, 'x', [], { device: 'd' }, { ...s, device: 1 }, { ...s, off: 'what' }, unsaid]) assert.equal(readState(bad), null, JSON.stringify(bad));
  for (const heartbeatMinutes of [undefined, null, 0, 16, 2.5, '10']) assert.equal(readState({ ...s, heartbeatMinutes }), null, String(heartbeatMinutes));
});

test('心跳按给定的间隔发送，停下后不再发', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let n = 0;
  const stop = startBeats(() => { n++; }, 10);
  t.mock.timers.tick(EVERY_MS - 1);
  assert.equal(n, 0);
  t.mock.timers.tick(1);
  assert.equal(n, 1);
  t.mock.timers.tick(EVERY_MS * 3);
  assert.equal(n, 4);
  stop();
  t.mock.timers.tick(EVERY_MS * 3);
  assert.equal(n, 4);
  // 第一条之前停下
  let m = 0;
  startBeats(() => { m++; }, 10)();
  t.mock.timers.tick(EVERY_MS);
  assert.equal(m, 0);
});

test('发送一条心跳：通过 SDK 发送一个事件；接收端未接受时失败', async t => {
  const calls: { url: string; init: RequestInit }[] = [];
  let status = 200;
  let receipt: Record<string, unknown> = { deviceId: 'd', sessionId: 'native' };
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(Response.json(receipt, { status }));
  });
  const beat: Beat = { device: 'd', session: 's', app: '1.2.3' };
  const send = () => postBeat(URL, beat, 'heartbeat', { measured: false }, new AbortController().signal);
  assert.equal(await send(), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, URL);
  assert.equal(calls[0]?.init.method, 'POST');
  const headers = new Headers(calls[0]?.init.headers);
  assert.ok(headers.get('openpanel-client-id'));
  assert.equal(headers.get('openpanel-sdk-name'), 'foxpanel');
  assert.equal(headers.has('openpanel-client-secret'), false);
  assert.equal(calls[0]?.init.redirect, 'error');
  assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), {
    type: 'track', payload: { name: 'heartbeat', profileId: 'd', properties: { session: 's', app: '1.2.3', measured: false } },
  });
  for (const minutes of [1, 4, 15]) {
    receipt['heartbeatMinutes'] = minutes;
    assert.equal(await send(), minutes);
  }
  for (const invalid of [0, -1, 16, 2.5, null, '1', true, {}]) {
    receipt['heartbeatMinutes'] = invalid;
    assert.equal(await send(), null);
  }
  receipt = { deviceId: 'other', sessionId: 'native' };
  await assert.rejects(send(), /event not accepted/);
  receipt = { deviceId: 'd', sessionId: '' };
  await assert.rejects(send(), /event not accepted/);
  status = 401;
  receipt = { deviceId: 'd', sessionId: 'native' };
  calls.length = 0;
  await assert.rejects(send(), /HTTP 401/);
  assert.equal(calls.length, 1);   // 失败后不自动重试
});

test('卸载组件时中止未完成的请求，此后不再发送，也不记录失败', async t => {
  fakeTimers(t);
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    const { signal } = init;
    assert.ok(signal);
    signals.push(signal);
    return new Promise<Response>((_resolve, reject) => { signal.addEventListener('abort', () => { reject(signal.reason as Error); }); });
  });
  const r = await rig({ post: postBeat });
  assert.equal(signals.length, 2);
  await r.dispose();
  assert.ok(signals.every(s => s.aborted));
  t.mock.timers.tick(EVERY_MS * 2);
  await r.settle();
  assert.equal(signals.length, 2);
  assert.deepEqual(r.logs, ['info heartbeat on']);
});

interface Rig {
  posted: Beat[];
  logs: string[];
  states: TelemetryState[];           // 组件经 ctx.state 发布的状态
  store: Map<string, unknown>;        // 组件数据
  fail: { on: boolean };              // 发送失败
  settle(): Promise<void>;            // 等组件的异步启动做完
  dispose(): Promise<void>;
}

// 模拟的计时器：心跳间隔由测试推进
function fakeTimers(t: TestContext): void {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
}

// 不产生诊断事件的诊断服务
const silent = (): DiagnosticsService => ({ run: crypto.randomUUID(), on: () => () => undefined, reset: () => undefined });

// 装上遥测组件：over 是替换掉的依赖，config 是组件设置(未写的项：在线统计开启、诊断关闭)，packaged 是应用信息里的那一项，store 是已有的组件数据
async function rig(over: Partial<TelemetryDeps> = {}, config: Record<string, unknown> = {}, packaged = true, store = new Map<string, unknown>(), diagnostics = silent()): Promise<Rig> {
  const posted: Beat[] = [];
  const logs: string[] = [];
  const states: TelemetryState[] = [];
  const fail = { on: false };
  const state = {
    set: (data: unknown): void => { states.push(readState(structuredClone(data)) ?? assert.fail('状态的格式不对')); },
  };
  const storage = {
    get: (key: string): Promise<unknown> => Promise.resolve(store.get(key) ?? null),
    set: (key: string, value: unknown): Promise<void> => { store.set(key, value); return Promise.resolve(); },
    delete: (key: string): Promise<void> => { store.delete(key); return Promise.resolve(); },
  };
  const plugin = telemetry({
    endpoint: URL, env: {}, machineGuid: () => Promise.resolve(GUID),
    post: (_url, beat, name) => {
      if (name !== 'heartbeat') return Promise.resolve(10);
      posted.push(beat);
      return fail.on ? Promise.reject(new Error('offline')) : Promise.resolve(10);
    },
    ...over,
  });
  const settle = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });
  const root = new Context();
  const fiber = await root.extend({
    id: 'yanuo.telemetry', config: { enabled: true, diagnostics: false, ...config }, state, storage, diagnostics,
    relay: { use: () => ({ state: null, watch: () => () => {} }) },
    app: { info: appInfo({ packaged, runtime: { startupMs: 1200, gpuVendor: 0x10de } }) },
    log: (text: string, level = 'info'): void => { logs.push(`${level} ${text}`); },
  }).plugin(plugin as Plugin);
  await settle();
  return { posted, logs, states, store, fail, settle, dispose: async () => { await fiber.dispose(); } };
}

test('遥测组件：加载后按间隔发送心跳，包含设备标识、会话标识和程序版本；状态提供给主窗口；卸载后不再发送', async t => {
  fakeTimers(t);
  const r = await rig();
  assert.deepEqual(r.logs, ['info heartbeat on']);
  assert.deepEqual(r.states, [{ device: deviceId(GUID), session: r.states[0]?.session, heartbeatMinutes: 10, off: null }]);
  assert.equal(r.store.size, 0);
  assert.equal(r.posted.length, 0);
  t.mock.timers.tick(EVERY_MS);
  assert.equal(r.posted.length, 1);
  const beat = r.posted[0];
  assert.deepEqual(beat, { device: deviceId(GUID), session: r.states[0]?.session, app: '1.2.3' });
  assert.match(beat?.session ?? '', /^[0-9a-f-]{36}$/);
  t.mock.timers.tick(EVERY_MS * 2);
  assert.equal(r.posted.length, 3);
  assert.equal(new Set(r.posted.map(b => b.session)).size, 1);
  assert.equal(r.states.length, 1);
  await r.dispose();
  t.mock.timers.tick(EVERY_MS * 2);
  assert.equal(r.posted.length, 3);
});

test('独立授权才订阅诊断，在线统计总开关、开发版和环境变量同时生效', async t => {
  fakeTimers(t);
  const calls: string[] = [];
  const source: DiagnosticsService = {
    run: 'app-run',
    on() {
      calls.push('on');
      return () => calls.push('stop');
    },
    reset: () => calls.push('reset'),
  };
  const enabled = { diagnostics: true };
  for (const instance of [
    await rig({}, {}, true, undefined, source),
    await rig({}, { ...enabled, enabled: false }, true, undefined, source),
    await rig({}, enabled, false, undefined, source),
    await rig({ env: { DO_NOT_TRACK: '1' } }, enabled, true, undefined, source),
  ]) await instance.dispose();
  assert.deepEqual(calls, ['reset', 'reset', 'reset', 'reset']);
  const active = await rig({}, enabled, true, undefined, source);
  t.mock.timers.tick(EVERY_MS);
  assert.equal(active.posted[0]?.session, source.run);
  await active.dispose();
  assert.deepEqual(calls.slice(-2), ['on', 'stop']);
});

test('启动事件和设备环境各发一次，带启动耗时和显卡厂商；定时器只补心跳，停用后没有后续事件', async t => {
  fakeTimers(t);
  const events: string[] = [];
  const sent: Record<string, unknown> = {};
  const r = await rig({ post: async (_url, _beat, name, details) => { events.push(name); Object.assign(sent, details); return 10; } });
  assert.deepEqual(events, ['app_start', 'environment']);
  assert.deepEqual([sent['startupMs'], sent['gpu']], [1200, 'NVIDIA']);
  t.mock.timers.tick(EVERY_MS);
  await r.dispose();
  t.mock.timers.tick(EVERY_MS);
  assert.deepEqual(events, ['app_start', 'environment', 'heartbeat']);
  const disabled = await rig({ post: async () => { assert.fail('未授权的事件'); } }, { enabled: false });
  assert.equal(disabled.logs.length, 1);
  await disabled.dispose();
});

test('启动和心跳回执调整下次间隔，环境回执和卸载后到达的回执无效', async t => {
  fakeTimers(t);
  let release!: (minutes: number) => void;
  const pending = new Promise<number>(resolve => { release = resolve; });
  let beats = 0;
  const r = await rig({ post: async (_url, _beat, name) => {
    if (name === 'app_start') return 3;
    if (name === 'environment') return 1;
    return ++beats === 1 ? 12 : pending;
  } });
  assert.equal(r.states.at(-1)?.heartbeatMinutes, 3);
  t.mock.timers.tick(3 * 60_000 - 1);
  assert.equal(beats, 0);
  t.mock.timers.tick(1);
  await r.settle();
  assert.equal(r.states.at(-1)?.heartbeatMinutes, 12);
  t.mock.timers.tick(12 * 60_000 - 1);
  assert.equal(beats, 1);
  t.mock.timers.tick(1);
  assert.equal(beats, 2);
  await r.dispose();
  release(1);
  await r.settle();
  t.mock.timers.tick(20 * 60_000);
  assert.equal(beats, 2);
  assert.equal(r.states.at(-1)?.heartbeatMinutes, 12);
});

test('心跳的回执没有给出有效间隔、或发送失败时，沿用当前间隔', async t => {
  fakeTimers(t);
  const receipts: (number | null | Error)[] = [null, new Error('offline'), 5];
  let beats = 0;
  const r = await rig({ post: (_url, _beat, name) => {
    if (name !== 'heartbeat') return Promise.resolve(name === 'app_start' ? 3 : null);
    const next = receipts[beats++] ?? null;
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  } });
  for (const expected of [3, 3, 5]) {
    t.mock.timers.tick(3 * 60_000);
    await r.settle();
    assert.equal(r.states.at(-1)?.heartbeatMinutes, expected);
  }
  assert.equal(beats, 3);
  // 间隔没有变化时不重新发布状态：初始、3 分钟、5 分钟各一份
  assert.deepEqual(r.states.map(s => s.heartbeatMinutes), [10, 3, 5]);
  await r.dispose();
});

test('遥测组件：发送失败时仅记录一行日志，心跳不补发', async t => {
  fakeTimers(t);
  const r = await rig();
  r.fail.on = true;
  t.mock.timers.tick(EVERY_MS);
  t.mock.timers.tick(EVERY_MS);
  await r.settle();
  assert.equal(r.posted.length, 2);
  assert.deepEqual(r.logs, ['info heartbeat on', 'warn event not sent: offline']);
  r.fail.on = false;
  t.mock.timers.tick(EVERY_MS);
  await r.settle();
  assert.equal(r.posted.length, 3);
  await r.dispose();
});

test('遥测组件：设置中关闭、从源码启动、无接收地址、环境变量禁用时不发送', async t => {
  fakeTimers(t);
  const cases: [string, Promise<Rig>][] = [
    ['disabled', rig({}, { enabled: false })],
    ['dev', rig({}, { enabled: true }, false)],
    ['unconfigured', rig({ endpoint: '' })],
    ['env', rig({ env: { FOXPANEL_NO_TELEMETRY: '1' } })],
  ];
  for (const [off, made] of cases) {
    const r = await made;
    assert.equal(r.states.at(-1)?.off, off);
    assert.deepEqual(r.logs, [`info heartbeat off: ${off}`]);
    t.mock.timers.tick(EVERY_MS);
    t.mock.timers.tick(EVERY_MS);
    assert.equal(r.posted.length, 0, off);
    await r.dispose();
  }
});

test('遥测组件：无法读取 MachineGuid 时使用随机设备标识，保存在组件数据中供后续沿用', async t => {
  fakeTimers(t);
  const store = new Map<string, unknown>();
  const first = await rig({ machineGuid: () => Promise.resolve(null) }, { enabled: true }, true, store);
  const device = first.states.at(-1)?.device ?? '';
  assert.match(device, /^[0-9a-f]{64}$/);
  assert.equal(store.get('device'), device);
  await first.dispose();
  const again = await rig({ machineGuid: () => Promise.resolve(null) }, { enabled: true }, true, store);
  assert.equal(again.states.at(-1)?.device, device);
  await again.dispose();
});
