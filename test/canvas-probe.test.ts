import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CanvasFeed, PanelPageState, XrFrame, XrHandle, XrLayer } from '@konkon-lab/foxpanel-sdk';
import { LOADED, PAINT, PAINTED, readPaint } from '../dev/canvas-probe/src/channels.ts';
import { COLORS, LAYER, mount, TURN_MS, type ProbeContext, type ProbeState } from '../dev/canvas-probe/src/main.ts';
import { parseManifest } from '../src/shared/manifest.ts';

// 假的宿主：记录发给画布页面的内容、停画和恢复、重画请求；frame 给一帧快照，repaint 是悬浮层报出的重画编号
function rig() {
  const states: ProbeState[] = [];
  const logs: string[] = [];
  const sent: unknown[] = [];
  const painting: boolean[] = [];
  const cleanups: (() => void)[] = [];
  const heard = new Map<string, (data: unknown) => void>();
  let onFrame: (frame: XrFrame) => void = () => undefined;
  let onState: (state: PanelPageState, detail?: string) => void = () => undefined;
  const r = {
    states, logs, sent, painting, layers: [] as readonly XrLayer[], requests: 0, closed: false, released: false,
    frame: (repaint = 0, session: XrFrame['session'] = 'tracking'): void => onFrame({ session, layers: { [LAYER]: { repaint } } } as unknown as XrFrame),
    page: (state: PanelPageState, detail?: string): void => onState(state, detail),
    hear: (channel: string, data?: unknown): void => heard.get(channel)?.(data),
    unload: (): void => { for (const fn of cleanups) fn(); },
  };
  const feed = {
    onState: (fn: typeof onState) => { onState = fn; },
    setPainting: (on: boolean) => { painting.push(on); },
    repaint: () => ++r.requests,
    close: () => { r.closed = true; },
  } as unknown as CanvasFeed;
  const handle = {
    setLayers: (layers: readonly XrLayer[]) => { r.layers = layers; },
    onFrame: (fn: typeof onFrame) => { onFrame = fn; return () => undefined; },
    release: () => { r.released = true; },
  } as unknown as XrHandle;
  mount({
    xr: { acquire: () => handle },
    canvas: { open: () => feed },
    bus: {
      on: (channel: string, fn: (data: unknown) => void) => { heard.set(channel, fn); return () => undefined; },
      send: (channel: string, data: unknown) => { if (channel === PAINT) sent.push(data); },
    } as unknown as ProbeContext['bus'],
    state: { set: (value: unknown) => { states.push(value as ProbeState); } } as ProbeContext['state'],
    log: (text, level) => { logs.push(`${level ?? 'info'}: ${text}`); },
    effect: run => { cleanups.push(run()); },
  });
  return r;
}

test('画布页面探针：回执之后才请求重画，纹理里是这次请求的画面时停画并换下一版，各版完成后发布用时', () => {
  const r = rig();
  assert.deepEqual(r.layers.map(l => [l.key, l.source, l.shown, l.standby]), [[LAYER, { canvas: 'canvas.js' }, false, true]]);
  r.frame(0, 'off');
  assert.deepEqual(r.sent, [], '没有连接时不发送');
  COLORS.forEach((color, rev) => {
    r.frame(rev);
    assert.deepEqual(readPaint(r.sent.at(-1)), { rev, color: `rgb(${color.join(' ')})` });
    r.frame(rev);
    assert.equal(r.requests, rev, '没有回执时不请求重画');
    r.hear(PAINTED, rev - 1);
    assert.equal(r.requests, rev, '上一版的回执不算');
    r.hear(PAINTED, rev);
    r.hear(PAINTED, rev);
    assert.equal(r.requests, rev + 1, '一版只请求一次');
    r.frame(rev);
    assert.equal(r.painting.at(-1), true, '纹理里还是上一次请求的画面');
    r.frame(rev + 1);
    assert.equal(r.painting.at(-1), false);
  });
  const done = r.states.at(-1);
  assert.ok(done?.phase === 'done');
  assert.equal(done.ms.length, COLORS.length);
  r.frame(COLORS.length);
  assert.equal(r.sent.length, COLORS.length, '完成之后不再发送');
  r.unload();
  assert.deepEqual([r.closed, r.released], [true, true]);
});

test('画布页面探针：页面加载完成时重发当前的一版；页面无法打开、一版超时未完成时报告失败', () => {
  const late = rig();
  late.hear(LOADED);
  assert.deepEqual(late.sent, [], '还没有开始时不发送');
  late.frame();
  late.hear(LOADED);
  assert.deepEqual(late.sent.map(s => readPaint(s)?.rev), [0, 0]);

  const failed = rig();
  failed.page('failed', 'no such entry');
  assert.deepEqual(failed.states.at(-1), { phase: 'failed', reason: 'the page cannot open: no such entry' });
  assert.match(failed.logs.at(-1) ?? '', /^error: canvas probe: /);

  const now = performance.now;
  let clock = 0;
  performance.now = () => clock;
  try {
    const undrawn = rig();
    const stuck = rig();
    for (const r of [undrawn, stuck]) r.frame();
    stuck.hear(PAINTED, 0);
    clock = TURN_MS;
    for (const r of [undrawn, stuck]) r.frame();
    assert.deepEqual(undrawn.states.at(-1), { phase: 'failed', reason: `version 0 was not drawn in ${TURN_MS} ms` });
    assert.deepEqual(stuck.states.at(-1), { phase: 'failed', reason: `version 0 did not reach the overlay in ${TURN_MS} ms` });
  } finally {
    performance.now = now;
  }
});

test('画布页面探针的清单：只有主进程入口，自己一个进程', () => {
  const file = path.resolve(import.meta.dirname, '..', 'dev', 'canvas-probe', 'component.json');
  const parsed = parseManifest(JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.ok(parsed.ok);
  const m = parsed.manifest;
  assert.deepEqual([m.id, m.main, m.process], ['yanuo.canvas-probe', 'main.js', 'own']);
});
