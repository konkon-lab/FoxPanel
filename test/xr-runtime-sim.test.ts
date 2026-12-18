import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';
import type { FromRuntime } from '../src/shared/xr-thread.ts';
import { EYE_LIMITS } from '../src/xr/eyes.ts';
import { FakeGpu } from '../src/xr/fake.ts';
import type { Mat34 } from '../src/shared/xr-mat.ts';
import { Runtime } from '../src/xr/runtime.ts';
import { aimPose, createSim, encodePng, parseScript, squareHit, type SimGpu, type SimResult } from '../src/xr/sim.ts';
import { FakeIpc, rig, Side, simpleActions, writeActions } from './xr-runtime-helpers.ts';

const SPOT: Mat34 = [1, 0, 0, 0, 0, 1, 0, 1.5, 0, 0, 1, -1];

test('模拟脚本：收窄各步；格式不对时指出第几步', () => {
  const script = parseScript({
    hz: 60, end: 100, steps: [
      { at: 0, head: [1, 0, 0, 0, 0, 1, 0, 1.7, 0, 0, 1, 0] },
      { at: 0, hand: 'left', press: '/actions/one/in/Click', down: true },
      { at: 10, hand: 'right', tilt: [0.5, -1], action: '/actions/one/in/Stick' },
      { at: 20, hand: 'right', aim: [0.5, 0.5], layer: 'board' },
      { at: 30, snap: 'mid' },
    ],
  }, 'C:/s');
  assert.equal(script.hz, 60);
  assert.deepEqual(script.steps.map(s => s.kind), ['head', 'press', 'tilt', 'aim', 'snap']);
  assert.throws(() => parseScript({ end: 0, steps: [{ at: 0, hand: 'left', press: 'Click', down: true }] }, '.'), /第 1 步：press 应为动作的完整路径/);
  assert.throws(() => parseScript({ end: 0, steps: [{ at: 0, hand: 'left', aim: [0.5, 0.5] }] }, '.'), /须指定 layer/);
  assert.throws(() => parseScript({ end: 5, steps: [{ at: 10, snap: 'x' }] }, '.'), /end 应为不小于最后一步/);
  assert.throws(() => parseScript({ end: 5, steps: [{ at: 3, snap: 'x' }, { at: 1, snap: 'y' }] }, '.'), /第 2 步：at 不能比前一步小/);
});

test('模拟模式的几何：正方形求交和 SteamVR 的一样(不分正反面)，指着一点的手在它正前方', () => {
  const hand = aimPose(SPOT, 0.5, 0.5, 0.75, 0.25);
  assert.deepEqual(hand.slice(3, 4).concat(hand.slice(7, 8), hand.slice(11, 12)), [0.125, 1.5625, -0.7]);
  const hit = squareHit([0.125, 1.5625, -0.7], [0, 0, -2], SPOT, 0.5);
  assert.ok(hit);
  assert.ok(Math.abs(hit.u - 0.75) < 1e-9 && Math.abs(hit.v - 0.625) < 1e-9);
  assert.ok(Math.abs(hit.distance - 0.3) < 1e-9);
  assert.equal(squareHit([0.125, 1.5625, -0.7], [0, 0, 1], SPOT, 0.5), null, '背向');
  assert.equal(squareHit([2, 1.5, -0.7], [0, 0, -1], SPOT, 0.5), null, '打偏');
});

test('PNG：预乘的 BGRA 换成不预乘的 RGBA；RGBA 原样', () => {
  const png = encodePng(1, 1, new Uint8Array([0, 64, 128, 128]), true);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(encodePng(2, 1, new Uint8Array(8), false).length > 40);
});

test('模拟模式：运行时用它代替 SteamVR，按脚本推进姿态和按键；到时间存各悬浮窗口的画面和状态，只跑一次', () => {
  const saved = new Map<string, Buffer | string>();
  const logs: string[] = [];
  const backend = createSim(parseScript({
    hz: 1000, end: 20, steps: [
      { at: 0, head: [1, 0, 0, 0, 0, 1, 0, 1.75, 0, 0, 1, 0] },
      { at: 0, hand: 'right', press: '/actions/one/in/Click', down: true },
    ],
  }, 'C:/out'), {
    gpu: () => Object.assign(new FakeGpu(), { readback: (_t: unknown, w: number, h: number) => new Uint8Array(w * h * 4) }) satisfies SimGpu,
    save: (file, data) => saved.set(file, data),
    sleep: () => {},
    log: text => logs.push(text),
  });
  const r = rig(root => [writeActions(root, 'a.one', simpleActions('one'))]);
  const posts: FromRuntime[] = [];
  const ipc = new FakeIpc();
  ipc.processes.set(9, 1n);
  const runtime = new Runtime({ appKey: 'k', appDir: r.dir, dataDir: r.dir, exe: 'x', args: '', dll: '', sim: 'script.json', fragments: [{ component: 'a.one', dir: `${r.dir}/a.one` }] },
    { backend, ipc, post: m => posts.push(m), now: () => performance.now(), timeOrigin: 0, pid: 1, eyeLimits: EYE_LIMITS });
  runtime.receive({ t: 'acquire', component: 'a.one', lease: 1, pid: 9, created: '1', options: {} });
  const linked = posts.find(p => p.t === 'linked');
  assert.ok(linked?.t === 'linked');
  const side = new Side(ipc.memoryOf(9, BigInt(linked.mapping)), 9);
  side.send({ kind: 'image', name: 'dot', width: 1, height: 1, pixels: new Uint8Array([255, 0, 0, 255]) });
  side.desire({ layers: [{ key: 'dot', source: { image: 'dot' }, place: { space: 'standing', mat: SPOT }, meters: 0.25, shown: true }], sets: [{ name: '/actions/one', block: false }] });
  assert.ok(runtime.live);
  runtime.tick();
  runtime.tick();
  const f = side.frame();
  assert.ok(f);
  assert.ok(Math.abs((f.poses.standing?.head.mat[7] ?? 0) - 1.75) < 1e-6);
  assert.equal(f.actions['/actions/one/in/Click']?.right.down, true);
  const until = performance.now() + 2000;
  while (logs.length === 0 && performance.now() < until) runtime.tick();
  assert.deepEqual(logs, ['sim finished: C:\\out']);
  const result = JSON.parse(String(saved.get('C:\\out\\result.json'))) as SimResult;
  assert.equal(result.layers.length, 1);
  const layer = result.layers[0];
  assert.deepEqual({ key: layer?.key, visible: layer?.visible, meters: layer?.meters, origin: layer?.origin, size: layer?.size }, { key: 'k:a.one:dot', visible: true, meters: 0.25, origin: 'standing', size: { width: 1, height: 1 } });
  assert.equal(layer?.shows.length, 1);
  assert.ok(saved.has('C:\\out\\k_a.one_dot.png'));
  runtime.receive({ t: 'stop' });
  assert.equal(backend.running(), false, '只跑一次');
});

test('线程入口：收到 start 后建运行时；不认识的消息记一行；stop 后回 stopped、关掉端口、线程正常退出', async () => {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL('../src/xr/worker.ts', import.meta.url), { workerData: { port: port2 }, transferList: [port2] });
  const got: unknown[] = [];
  const stopped = new Promise<void>(resolve => port1.on('message', (m: unknown) => {
    got.push(m);
    if (typeof m === 'object' && m !== null && (m as { t?: unknown }).t === 'stopped') resolve();
  }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-worker-'));
  port1.postMessage({ t: 'start', start: { appKey: 'k', appDir: dir, dataDir: dir, exe: 'x', args: '', dll: 'none.dll', sim: null, fragments: [] } });
  port1.postMessage({ t: 'what' });
  port1.postMessage({ t: 'stop' });
  await stopped;
  const code = await new Promise<number>(resolve => worker.on('exit', resolve));
  port1.close();
  assert.equal(code, 0);
  assert.deepEqual(got, [{ t: 'log', text: 'unknown message from the main thread', level: 'warn' }, { t: 'stopped' }]);
});

test('线程入口：没接住的错误记一行 error，收尾后以 1 退出', async () => {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL('../src/xr/worker.ts', import.meta.url), { workerData: { port: port2 }, transferList: [port2] });
  const got: unknown[] = [];
  port1.on('message', (m: unknown) => void got.push(m));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-worker-'));
  const exited = new Promise<number>(resolve => worker.on('exit', resolve));
  // 模拟模式的脚本不存在：建运行时时抛出
  port1.postMessage({ t: 'start', start: { appKey: 'k', appDir: dir, dataDir: dir, exe: 'x', args: '', dll: 'none.dll', sim: path.join(dir, 'missing.json'), fragments: [] } });
  const code = await exited;
  await new Promise(resolve => setImmediate(resolve));
  port1.close();
  assert.equal(code, 1);
  assert.ok(got.some(m => typeof m === 'object' && m !== null && (m as { level?: unknown }).level === 'error' && String((m as { text?: unknown }).text).startsWith('runtime failed')));
  assert.ok(!got.some(m => typeof m === 'object' && m !== null && (m as { t?: unknown }).t === 'stopped'));
});
