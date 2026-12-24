import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';
import { PNG } from 'pngjs';
import type { FromRuntime } from '../src/shared/xr-thread.ts';
import { EYE_LIMITS } from '../src/xr/eyes.ts';
import { FakeGpu } from '../src/xr/fake.ts';
import type { Mat34 } from '../src/shared/xr-mat.ts';
import { Runtime } from '../src/xr/runtime.ts';
import { aimPose, createSim, encodePng, fillSimEye, parseScript, simEyeColor, squareHit, type SimGpu, type SimResult } from '../src/xr/sim.ts';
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
  const pixels = (png: Buffer): [number, number, number[]] => {
    const { width, height, data } = PNG.sync.read(png);
    return [width, height, [...data]];
  };
  assert.deepEqual(pixels(encodePng(3, 1, new Uint8Array([0, 64, 128, 128, 10, 20, 30, 255, 9, 9, 9, 0]), true)), [3, 1, [255, 128, 0, 128, 30, 20, 10, 255, 0, 0, 0, 0]]);
  const rgba = [1, 2, 3, 4, 5, 6, 7, 0];
  assert.deepEqual(pixels(encodePng(1, 2, new Uint8Array(rgba), false)), [1, 2, rgba]);
});

// 假的显卡设备加上模拟模式要的两样：读回纹理(全 0)、建带内容的纹理(假设备里存图像的纹理，内容是给的像素)
function simGpu(gpu: FakeGpu): SimGpu {
  return Object.assign(gpu, {
    readback: (_t: unknown, w: number, h: number) => new Uint8Array(w * h * 4),
    createFilled: (width: number, height: number, format: number, pixels: Uint8Array): unknown => {
      const texture = gpu.createSnapshot(width, height, format);
      const made = gpu.objects.find(o => o === texture);
      if (made?.kind === 'snapshot') made.data.set(pixels);
      return texture;
    },
  });
}

test('模拟的眼睛图像：脚本里 eyes 的收窄；像素按格式在内存里的通道次序写，红是 x、绿是 y、蓝是帧号', () => {
  const script = (eyes: unknown): unknown => parseScript({ end: 0, steps: [], eyes }, '.').eyes;
  assert.equal(parseScript({ end: 0, steps: [] }, '.').eyes, null);
  assert.deepEqual(script({ width: 5200, height: 5200, formats: [27, 87] }), { width: 5200, height: 5200, formats: [27, 87] });
  assert.throws(() => script({ width: 0, height: 4, formats: [27, 87] }), /width、height/);
  assert.throws(() => script({ width: 4, height: 4, formats: [27, 10] }), /formats/);
  assert.throws(() => script({ width: 4, height: 4, formats: [27] }), /formats/);
  const eyes = { width: 3, height: 2, formats: [28, 87] as [number, number] };
  const left = new Uint8Array(24);
  fillSimEye(left, eyes, 0, 5);
  assert.deepEqual([...left], [0, 0, 5, 255, 1, 0, 5, 255, 2, 0, 5, 255, 0, 1, 5, 255, 1, 1, 5, 255, 2, 1, 5, 255]);
  const right = new Uint8Array(24);
  fillSimEye(right, eyes, 1, 5);
  assert.deepEqual([...right.subarray(4, 8)], [5, 64, 1, 255], '右眼是 BGRA：蓝、绿、红、透明度');
  assert.deepEqual(simEyeColor(1, 261, 258, 200), [2, 8, 5, 255]);
});

test('模拟的眼睛图像：运行时读回两只眼，内容是同一帧的；镜像纹理按引用计数放掉，同一帧里再取给同一张', () => {
  const gpus: FakeGpu[] = [];
  const backend = createSim(parseScript({ hz: 1000, end: 60_000, steps: [], eyes: { width: 8, height: 6, formats: [27, 87] } }, 'C:/out'), {
    gpu: () => {
      const gpu = new FakeGpu([], ipc.heap);
      gpus.push(gpu);
      return simGpu(gpu);
    },
    save: () => {},
    sleep: () => {},
    now: () => performance.now(),
    log: () => {},
  });
  const posts: FromRuntime[] = [];
  const ipc = new FakeIpc();
  ipc.processes.set(9, 1n);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-sim-eyes-'));
  const runtime = new Runtime({ appKey: 'k', appDir: dir, dataDir: dir, exe: 'x', args: '', dll: '', sim: 'script.json', fragments: [] },
    { backend, ipc, post: m => posts.push(m), now: () => performance.now(), timeOrigin: 0, pid: 1, eyeLimits: EYE_LIMITS });
  runtime.receive({ t: 'acquire', component: 'a.one', lease: 1, pid: 9, created: '1', options: { eyes: true } });
  const linked = posts.find(p => p.t === 'linked');
  assert.ok(linked?.t === 'linked');
  const side = new Side(ipc.memoryOf(9, BigInt(linked.mapping)), 9);
  side.drain();
  const box = { left: 1, top: 2, right: 5, bottom: 4 };
  side.send({ kind: 'eye', request: 1, eye: 0, box, space: 'standing' });
  side.send({ kind: 'eye', request: 2, eye: 1, box, space: 'standing' });
  runtime.tick();
  const [left, right] = side.drain().map(e => (e.kind === 'eye' ? e.eye : null));
  assert.ok(left && right);
  assert.deepEqual([left.order, right.order, left.width, left.height], ['rgba', 'bgra', 8, 6]);
  const bytes = (e: typeof left): number[] => [...ipc.bytesOf(9, e.handle).subarray(0, 4)];
  const frame = bytes(left)[2] ?? -1;
  assert.deepEqual(bytes(left), simEyeColor(0, frame, 1, 2));
  const [r, g, b, a] = simEyeColor(1, frame, 1, 2);
  assert.deepEqual(bytes(right), [b, g, r, a], '两只眼取自同一帧');
  assert.ok(posts.some(p => p.t === 'log' && p.text === 'eye image 8x6, format 27 (rgba); each eye has its own texture; a second request returns the same texture'));
  const gpu = gpus[0] ?? assert.fail('没有显卡设备');
  assert.deepEqual(gpu.live().filter(o => o.kind === 'snapshot'), [], '镜像纹理和快照都放掉了');
  assert.equal(gpu.args('createSnapshot').filter(([w, h]) => w === 8 && h === 6).length, 2, '每只眼这一帧只建一张镜像纹理');
  runtime.receive({ t: 'stop' });
});

test('模拟模式：运行时用它代替 SteamVR，按脚本推进姿态和按键；到时间存各悬浮窗口的画面和状态，只跑一次', () => {
  const saved = new Map<string, Buffer | string>();
  const logs: string[] = [];
  let time = 0;
  const now = (): number => time;
  const backend = createSim(parseScript({
    hz: 1000, end: 20, steps: [
      { at: 0, head: [1, 0, 0, 0, 0, 1, 0, 1.75, 0, 0, 1, 0] },
      { at: 0, hand: 'right', press: '/actions/one/in/Click', down: true },
    ],
  }, 'C:/out'), {
    gpu: () => simGpu(new FakeGpu()),
    save: (file, data) => saved.set(file, data),
    sleep: () => {},
    now,
    log: text => logs.push(text),
  });
  const r = rig(root => [writeActions(root, 'a.one', simpleActions('one'))]);
  const posts: FromRuntime[] = [];
  const ipc = new FakeIpc();
  ipc.processes.set(9, 1n);
  const runtime = new Runtime({ appKey: 'k', appDir: r.dir, dataDir: r.dir, exe: 'x', args: '', dll: '', sim: 'script.json', fragments: [{ component: 'a.one', dir: `${r.dir}/a.one` }] },
    { backend, ipc, post: m => posts.push(m), now, timeOrigin: 0, pid: 1, eyeLimits: EYE_LIMITS });
  runtime.receive({ t: 'acquire', component: 'a.one', lease: 1, pid: 9, created: '1', options: {} });
  const linked = posts.find(p => p.t === 'linked');
  assert.ok(linked?.t === 'linked');
  const side = new Side(ipc.memoryOf(9, BigInt(linked.mapping)), 9);
  side.send({ kind: 'image', name: 'dot', width: 1, height: 1, pixels: new Uint8Array([255, 0, 0, 255]) });
  side.desire({ layers: [{ key: 'dot', source: { image: 'dot' }, place: { space: 'standing', mat: SPOT }, meters: 0.25, shown: true }], sets: [{ name: '/actions/one', block: false }] });
  assert.ok(runtime.live);
  runtime.tick();
  time = 1;
  runtime.tick();
  const f = side.frame();
  assert.ok(f);
  assert.ok(Math.abs((f.poses.standing?.head.mat[7] ?? 0) - 1.75) < 1e-6);
  assert.equal(f.actions['/actions/one/in/Click']?.right.down, true);
  time = 19;
  runtime.tick();
  assert.deepEqual(logs, []);
  time = 20;
  runtime.tick();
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
  assert.deepEqual(got, [{ t: 'log', component: '', text: 'unknown message from the main thread', level: 'warn' }, { t: 'stopped' }]);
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
