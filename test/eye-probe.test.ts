import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { XrBox, XrEye, XrEyeImage, XrFrame, XrHandle, XrOptions } from '@konkon-lab/foxpanel-sdk';
import { mount, type ProbeContext, type ProbeState } from '../dev/eye-probe/src/main.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { simEyeColor } from '../src/xr/sim.ts';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const WIDTH = 6;
const HEIGHT = 4;
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 假的 ctx.xr：眼睛图像是模拟模式的图样，frameOf 给每次读回用哪一帧的内容；missing 为真时读不到
function rig(frameOf: (eye: XrEye, box: XrBox) => number = () => 3) {
  const states: ProbeState[] = [];
  const logs: string[] = [];
  const asks: { eye: XrEye; box: XrBox }[] = [];
  const acquired: XrOptions[] = [];
  let onFrame: (frame: XrFrame) => void = () => undefined;
  const cleanups: (() => void)[] = [];
  const r = {
    states, logs, asks, acquired, cleanups, missing: false, released: false,
    frame: (session: XrFrame['session'] = 'tracking'): void => onFrame({ session } as XrFrame),
  };
  const eye = (which: XrEye, box: XrBox): Promise<XrEyeImage | null> => {
    asks.push({ eye: which, box });
    if (r.missing) return Promise.resolve(null);
    const rgba: number[] = [];
    for (let y = box.top; y < box.bottom; y++) for (let x = box.left; x < box.right; x++) rgba.push(...simEyeColor(which, frameOf(which, box), x, y));
    return Promise.resolve({
      eye: which, box, rgba: Uint8Array.from(rgba), width: WIDTH, height: HEIGHT,
      frustum: { left: -1, right: 1, top: -1, bottom: 1 }, eyeToHead: IDENTITY, head: { valid: true, mat: IDENTITY },
    });
  };
  const handle = { eye, onFrame: (fn: (frame: XrFrame) => void) => { onFrame = fn; return () => undefined; }, release: () => { r.released = true; } } as unknown as XrHandle;
  const ctx: ProbeContext = {
    xr: { acquire: options => { acquired.push(options ?? {}); return handle; } },
    state: { set: (value: unknown) => { states.push(value as ProbeState); } } as ProbeContext['state'],
    log: (text, level) => { logs.push(`${level ?? 'info'}: ${text}`); },
    effect: run => { cleanups.push(run()); },
  };
  mount(ctx);
  return r;
}

test('探针：连上后读两只眼的整张图和各自正中的一行，发布大小、字节的和、两角的颜色，各行和整张相同时是同一帧', async () => {
  const r = rig();
  assert.deepEqual(r.acquired, [{ spaces: ['standing'], frames: true, eyes: true }]);
  assert.deepEqual(r.states, [{ phase: 'reading' }]);
  r.frame('off');
  assert.deepEqual(r.asks, []);
  r.frame();
  r.frame();
  await settle();
  await settle();
  const whole = { left: 0, top: 0, right: WIDTH, bottom: HEIGHT };
  const row = { left: 0, top: 2, right: WIDTH, bottom: 3 };
  assert.deepEqual(r.asks.slice(2), [{ eye: 0, box: whole }, { eye: 1, box: whole }, { eye: 0, box: row }, { eye: 1, box: row }]);
  const done = r.states.at(-1);
  assert.ok(done?.phase === 'done');
  const sum = (eye: 0 | 1): number => {
    let s = 0;
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) s += simEyeColor(eye, 3, x, y).reduce((a, b) => a + b, 0);
    return s;
  };
  assert.deepEqual(done.eyes, [
    { width: WIDTH, height: HEIGHT, bytes: WIDTH * HEIGHT * 4, sum: sum(0), first: simEyeColor(0, 3, 0, 0), last: simEyeColor(0, 3, WIDTH - 1, HEIGHT - 1) },
    { width: WIDTH, height: HEIGHT, bytes: WIDTH * HEIGHT * 4, sum: sum(1), first: simEyeColor(1, 3, 0, 0), last: simEyeColor(1, 3, WIDTH - 1, HEIGHT - 1) },
  ]);
  assert.equal(done.steady, true);
  assert.equal(r.logs.length, 1);
  r.frame();
  await settle();
  assert.equal(r.asks.length, 6, '读到之后不再读');
  for (const fn of r.cleanups) fn();
  assert.equal(r.released, true);
});

test('探针：正中的一行和整张图不是同一帧时不算同一帧；一直读不到时试 10 次后报告失败', async () => {
  const torn = rig((_eye, box) => (box.bottom - box.top === 1 && box.right > 1 ? 4 : 3));
  torn.frame();
  await settle();
  await settle();
  const state = torn.states.at(-1);
  assert.ok(state?.phase === 'done' && !state.steady);

  const blind = rig();
  blind.missing = true;
  const now = performance.now;
  let clock = 0;
  performance.now = () => clock;
  try {
    for (let i = 0; i < 12; i++) {
      blind.frame();
      await settle();
      clock += 500;
    }
  } finally {
    performance.now = now;
  }
  assert.deepEqual(blind.states.at(-1), { phase: 'failed', reason: 'no eye image' });
  assert.equal(blind.asks.length, 20);
  assert.match(blind.logs.at(-1) ?? '', /^warn: eye probe: /);
});

test('探针的清单：只有主进程入口，自己一个进程', () => {
  const dir = path.resolve(import.meta.dirname, '..', 'dev', 'eye-probe');
  const parsed = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')));
  assert.ok(parsed.ok);
  const m = parsed.manifest;
  assert.deepEqual([m.id, m.main, m.process], ['yanuo.eye-probe', 'main.js', 'own']);
});
