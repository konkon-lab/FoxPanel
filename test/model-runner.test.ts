// 模型的调度(components/_shared/model-runner.ts)：任务逐个执行、按需加载和释放、加载失败的记录、文件未下载、闲置和提前释放、超时和停用。
// 模型使用模拟实现，计时使用模拟时钟。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelRunner, type RunnerState } from '../components/_shared/model-runner.ts';
import { until } from './wait.ts';

type Pack = 'a' | 'b';
interface Fake {
  pack: Pack;
  close(): Promise<void>;
}

const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const nothing = (): Promise<void> => Promise.resolve();
const IDLE_A = 60_000;
const IDLE_B = 20_000;

// 两组模拟模型的调度。events 依次记录加载、释放；missing 为未下载完整的组，broken 为加载时失败的组
function runnerWith(over: { idleMs?: number; early?: () => string | null } = {}) {
  const r = {
    events: [] as string[],
    logs: [] as string[],
    states: [] as RunnerState<Pack>[],
    missing: new Set<Pack>(),
    broken: new Set<Pack>(),
  };
  const pack = (name: Pack, idleMs: number) => ({
    name: `model ${name}`,
    idleMs: over.idleMs ?? idleMs,
    ready: () => !r.missing.has(name),
    load: async (): Promise<Fake> => {
      r.events.push(`load ${name}`);
      await tick();
      if (r.broken.has(name)) throw new Error(`bad file ${name}`);
      return { pack: name, close: async () => { await tick(); r.events.push(`close ${name}`); } };
    },
  });
  const runner = new ModelRunner<Pack, Fake>({
    packs: { a: pack('a', IDLE_A), b: pack('b', IDLE_B) },
    ...(over.early && { early: over.early }),
    log: (text, level = 'info') => { r.logs.push(`${level} ${text.replace(/in [\d.]+s$/, 'in Ns')}`); },
    changed: () => { r.states.push(runner.state); },
  });
  return { ...r, runner };
}

// 推进模拟时钟后等待由此触发的释放完成
async function pass(t: { mock: { timers: { tick(ms: number): void } } }, ms: number): Promise<void> {
  t.mock.timers.tick(ms);
  for (let i = 0; i < 5; i++) await tick();
}

test('按需加载所需的一组并释放另一组，同一组不重复加载；加载期间状态中写明', async () => {
  const { runner, events, logs, states } = runnerWith();
  assert.equal(await runner.run('a', async model => model.pack), 'a');
  assert.deepEqual(states.at(-1), { pack: 'a', loading: false, fault: null });
  assert.ok(states.some(s => s.loading && s.pack === 'a'));
  await runner.run('a', nothing);
  await runner.run('b', nothing);
  assert.deepEqual(events, ['load a', 'close a', 'load b']);
  await runner.release();
  assert.deepEqual([events.at(-1), runner.state.pack], ['close b', null]);
  assert.deepEqual(logs, ['info model a loaded in Ns', 'info model b loaded in Ns']);
  await runner.close();
});

test('任务逐个执行，单个任务失败不影响后续任务', async () => {
  const { runner, events } = runnerWith();
  const order: number[] = [];
  const results = await Promise.allSettled([1, 2, 3].map(n => runner.run('a', async () => {
    order.push(n);
    await tick();
    order.push(-n);
    if (n === 2) throw new Error('坏了');
  })));
  assert.deepEqual(order, [1, -1, 2, -2, 3, -3]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.deepEqual([events, runner.state.fault], [['load a'], null]);
  await runner.close();
});

test('加载失败时记录组和原因，下一个任务重新加载；加载成功后清除', async () => {
  const { runner, events, broken } = runnerWith();
  broken.add('a');
  await assert.rejects(runner.run('a', nothing), /bad file a/);
  assert.deepEqual([runner.state.pack, runner.state.loading, runner.state.fault?.pack, runner.state.fault?.error.message], [null, false, 'a', 'bad file a']);
  broken.clear();
  await runner.run('a', nothing);
  assert.deepEqual([events, runner.state.fault], [['load a', 'load a'], null]);
  await runner.close();
});

test('变更一组的文件：该组已加载时先行释放，仅清除该组的失败原因；另一组不受影响', async () => {
  const { runner, events, broken } = runnerWith();
  broken.add('a');
  await assert.rejects(runner.run('a', nothing), /bad file a/);
  await runner.vacate('b', async () => { events.push('files b'); });
  assert.equal(runner.state.fault?.pack, 'a');
  await runner.vacate('a', async () => { events.push('files a'); });
  assert.equal(runner.state.fault, null);
  await runner.run('b', nothing);
  await runner.vacate('a', async () => { events.push('files a'); });
  await runner.vacate('b', async () => { events.push('files b'); });
  assert.deepEqual(events, ['load a', 'files b', 'files a', 'load b', 'files a', 'close b', 'files b']);
  await runner.close();
});

test('文件未下载完整：立即失败，不等待正在执行的任务；排队期间文件被删除时轮到后失败；均不加载，不记为加载失败', async () => {
  const { runner, events, missing } = runnerWith();
  missing.add('b');
  let finish = (): void => undefined;
  const running = runner.run('a', () => new Promise<void>(resolve => { finish = resolve; }));
  await assert.rejects(runner.run('b', nothing), { message: 'model b not downloaded' });
  const removed = runner.vacate('a', async () => { missing.add('a'); });
  const queued = runner.run('a', nothing);
  await until(() => events.includes('load a'));
  await tick();
  finish();
  await Promise.all([running, removed]);
  await assert.rejects(queued, { message: 'model a not downloaded' });
  assert.deepEqual([events, runner.state], [['load a', 'close a'], { pack: null, loading: false, fault: null }]);
  await runner.close();
});

test('闲置达到该组的时限时释放，有新任务时重新加载；有任务时不计闲置', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { runner, events, logs } = runnerWith();
  await runner.run('a', () => pass(t, 2 * IDLE_A));
  await pass(t, IDLE_A - 1);
  assert.equal(runner.state.pack, 'a');
  // 完成一个任务后重新计时
  await runner.run('a', nothing);
  await pass(t, IDLE_A - 1);
  assert.equal(runner.state.pack, 'a');
  await pass(t, 1);
  assert.deepEqual([runner.state.pack, events], [null, ['load a', 'close a']]);
  await runner.run('b', nothing);
  await pass(t, IDLE_B);
  assert.equal(runner.state.pack, null);
  assert.deepEqual(logs.filter(l => l.includes('unloaded')), ['info model a unloaded: idle', 'info model b unloaded: idle']);
  await runner.close();
});

test('时限为 0 的组常驻；须提前释放时空闲后释放，有任务时不检查', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let why: string | null = null;
  let asked = 0;
  const { runner, logs } = runnerWith({ idleMs: 0, early: () => { asked++; return why; } });
  await runner.run('a', nothing);
  await pass(t, 24 * 3_600_000);
  assert.ok(asked > 0);
  assert.equal(runner.state.pack, 'a');
  why = 'no room';
  asked = 0;
  await runner.run('a', () => pass(t, 60_000));
  assert.deepEqual([asked, runner.state.pack], [0, 'a']);
  await pass(t, 10_000);
  assert.deepEqual([runner.state.pack, logs.at(-1)], [null, 'info model a unloaded: no room']);
  // 释放后不再检查
  asked = 0;
  await pass(t, 60_000);
  assert.equal(asked, 0);
  await runner.close();
});

test('任务中止时立即失败：执行中的由 signal 停止，排队中的轮到时跳过且不加载；后续任务正常执行', async () => {
  const { runner, events } = runnerWith();
  const late = new AbortController();
  const expired = new AbortController();
  let stopped = false;
  const running = runner.run('a', (_model, signal) => new Promise<void>((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      stopped = true;
      reject(new Error('stopped'));
    });
  }), late.signal);
  const queued = runner.run('b', nothing, expired.signal);
  await until(() => events.length > 0);
  await tick();
  expired.abort(new Error('too late'));
  await assert.rejects(queued, /too late/);
  assert.equal(stopped, false);
  late.abort(new Error('timed out'));
  await assert.rejects(running, /timed out/);
  assert.equal(await runner.run('a', async () => 'next'), 'next');
  assert.deepEqual([stopped, events], [true, ['load a']]);
  await assert.rejects(runner.run('a', nothing, AbortSignal.abort(new Error('already'))), /already/);
  await runner.close();
});

test('停用：执行中和排队中的任务立即失败，模型释放完毕后 close 才返回；此后的任务均被拒绝', async () => {
  const { runner, events } = runnerWith();
  const running = runner.run('a', (_model, signal) => new Promise<void>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('stopped')));
  }));
  const queued = runner.run('b', nothing);
  await until(() => events.length > 0);
  await tick();
  const closing = runner.close();
  await assert.rejects(running, /closing/);
  await assert.rejects(queued, /closing/);
  assert.deepEqual(events, ['load a']);
  await closing;
  assert.deepEqual(events, ['load a', 'close a']);
  await assert.rejects(runner.run('a', nothing), /closing/);
});
