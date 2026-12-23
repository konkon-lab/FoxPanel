// 开发用的端到端检查：核心的虚拟麦克风(VB-CABLE 后端)按实时速度送入 3 秒 440 Hz 的正弦波，同时从该线的录音端点录回，
// 输出录得片段的时长、其间是否存在中断(连续的静音)及响度。声音仅进入虚拟线。用法：node dev/mic-e2e.ts [卡顿毫秒]
// 指定卡顿毫秒时，每隔 1 秒让本线程忙等相应时长，检验送入声音的一侧能否承受。

import { systemClock } from '../src/main/clock.ts';
import { cableBackend, cableSystem, isCable } from '../src/main/virtual-mic/cable.ts';
import { describeEndpoint, scanEndpoints } from '../src/main/virtual-mic/endpoints.ts';
import { SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';
import { VirtualMic } from '../src/main/virtual-mic/virtual-mic.ts';
import { type CaptureStream, openCapture } from './audio-capture.ts';

const stall = Number(process.argv[2] ?? 0);
const SECONDS = 3;
const BLOCK = SAMPLE_RATE / 50;   // 一块 20 毫秒
const LEVEL = 8000;
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const capture: CaptureStream | undefined = scanEndpoints('capture', device => {
  const endpoint = describeEndpoint('capture', device);
  return endpoint.state === 'active' && isCable(endpoint) ? openCapture(device) : null;
})[0];
if (!capture) throw new Error('没有找到在用的 VB-CABLE 录音端点');

const logs: string[] = [];
const mic = new VirtualMic({
  backend: cableBackend({
    included: false, ...cableSystem,
    install: () => Promise.resolve({ kind: 'cancelled' }),
    uninstall: () => Promise.resolve({ kind: 'cancelled' }),
  }),
  now: () => performance.now(),
  setTimer: systemClock.setTimer,
  pid: process.pid,
  log: (text, level = 'info') => void logs.push(`${level} ${text}`),
  stateChanged: () => undefined,
  viewChanged: () => undefined,
});
mic.start();
await sleep(300);
console.log(JSON.stringify(mic.state()));

const recorded: number[] = [];
const drain = (): void => void recorded.push(...capture.read());
drain();
recorded.length = 0;

if (!mic.begin('probe', 1, 0)) throw new Error(`begin 没收下：${logs.join(' | ')}`);
const began = performance.now();
let sent = 0;
let nextStall = 1000;
while (sent < SECONDS * SAMPLE_RATE) {
  const due = Math.floor(((performance.now() - began) / 1000) * SAMPLE_RATE) + BLOCK;
  while (sent < due && sent < SECONDS * SAMPLE_RATE) {
    const block = Int16Array.from({ length: BLOCK }, (_, i) => Math.round(LEVEL * Math.sin((2 * Math.PI * 440 * (sent + i)) / SAMPLE_RATE)));
    mic.audio('probe', 1, new Uint8Array(block.buffer));
    sent += BLOCK;
  }
  if (stall > 0 && performance.now() - began >= nextStall) {
    const until = performance.now() + stall;
    while (performance.now() < until) { /* 忙等 */ }
    nextStall += 1000;
  }
  drain();
  await sleep(5);
}
mic.end('probe', 1);
for (let i = 0; i < 300; i++) {
  drain();
  await sleep(5);
}
mic.stop();
capture.close();

// 录得的声音：首个与末个非静音采样之间视为一段；其中连续 96 个(2 毫秒)以上接近静音的采样视为一处中断
const loud = (v: number): boolean => Math.abs(v) > 200;
const first = recorded.findIndex(loud);
const last = recorded.findLastIndex(loud);
const gaps: { atMs: number; ms: number }[] = [];
let run = 0;
for (let i = first; i <= last; i++) {
  if (!loud(recorded[i] ?? 0) && Math.abs(recorded[i] ?? 0) < 20) run++;
  else {
    if (run >= 96) gaps.push({ atMs: Math.round(((i - run - first) / SAMPLE_RATE) * 1000), ms: Math.round((run / SAMPLE_RATE) * 1000) });
    run = 0;
  }
}
const peak = recorded.slice(Math.max(first, 0), last + 1).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
console.log(JSON.stringify({
  wallMs: Math.round(performance.now() - began), recordedMs: Math.round((recorded.length / SAMPLE_RATE) * 1000),
  stallMs: stall, sentMs: (sent / SAMPLE_RATE) * 1000, heardMs: first < 0 ? 0 : Math.round(((last + 1 - first) / SAMPLE_RATE) * 1000),
  silenceBeforeMs: first < 0 ? null : Math.round((first / SAMPLE_RATE) * 1000), peak, gaps,
}));
for (const line of logs) console.log(line);
