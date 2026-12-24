// VR 运行时工作线程的入口(打成 dist/xr-worker.js)。主线程的消息都走 workerData.port 这一个专用端口，第一条是 start。
// 连着 SteamVR 时帧循环不回事件循环：每帧等合成器(pace)、用 receiveMessageOnPort 取完端口上的消息、跑一帧(tick)；
// 没连着时回到事件循环，端口上的消息照常收，每秒 idle() 一次(判组件死没死、到时间就探测)。
// 没接住的错误：收尾(拆悬浮窗口、放掉显卡设备、结束连接)后以非 0 退出，由主线程重起。

import { MessagePort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import type { FromRuntime, XrStart } from '../shared/xr-thread.ts';
import { errorText, isObject } from '../shared/util.ts';
import { EYE_LIMITS } from './eyes.ts';
import { NativeGpu, nativeBackend, nativeIpc, sleep } from './native.ts';
import { Runtime, toRuntimeOf } from './runtime.ts';
import { loadSim } from './sim.ts';

const IDLE_MS = 1000;                 // 没连着时 idle() 的间隔(毫秒)

const data: unknown = workerData;
const raw = isObject(data) ? data['port'] : null;
if (!(raw instanceof MessagePort)) throw new Error('vr: the runtime thread got no port from the main thread');
const port = raw;

const post = (m: FromRuntime): void => port.postMessage(m);
let runtime: Runtime | null = null;
let looping = false;

function create(start: XrStart): Runtime {
  const log = (text: string, level: 'info' | 'warn' | 'error' = 'info'): void => post({ t: 'log', text, level });
  const now = (): number => performance.now();
  const backend = start.sim === null ? nativeBackend(start.dll) : loadSim(start.sim, {
    gpu: luid => new NativeGpu(luid),
    sleep,
    now,
    log: (text, level) => log(text, level),
  });
  return new Runtime(start, { backend, ipc: nativeIpc(), post, now, timeOrigin: performance.timeOrigin, pid: process.pid, eyeLimits: EYE_LIMITS });
}

function handle(message: unknown): void {
  const m = toRuntimeOf(message);
  if (!m) {
    post({ t: 'log', text: 'unknown message from the main thread', level: 'warn' });
    return;
  }
  if (!runtime) {
    if (m.t === 'start') runtime = create(m.start);
    return;
  }
  runtime.receive(m);
}

// 连着时一直跑帧循环；断开、收完尾时回到事件循环
function run(): void {
  if (looping) return;
  looping = true;
  try {
    while (runtime?.live && !runtime.done) {
      runtime.pace();
      for (let got = receiveMessageOnPort(port); got; got = receiveMessageOnPort(port)) handle(got.message);
      runtime.tick();
    }
  } finally {
    looping = false;
  }
  if (runtime?.done) finish();
}

const timer = setInterval(() => guard(() => {
  runtime?.idle();
  run();
}), IDLE_MS);

function finish(): void {
  clearInterval(timer);
  port.close();
}

// 跑 fn；没接住的错误收尾后以非 0 退出
function guard(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    post({ t: 'log', text: `runtime failed: ${e instanceof Error ? e.stack ?? e.message : errorText(e)}`, level: 'error' });
    try {
      runtime?.abort();
    } catch { /* 收尾时又出错 */ }
    finish();
    process.exit(1);
  }
}

port.on('message', (message: unknown) => guard(() => {
  handle(message);
  run();
}));
