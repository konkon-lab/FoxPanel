import test from 'node:test';
import assert from 'node:assert/strict';
import type { XrLayer } from '@konkon-lab/foxpanel-sdk';
import { HEARTBEAT_MS } from '../src/xr/clients.ts';
import type { Mat34 } from '../src/shared/xr-mat.ts';
import { EVENT_QUIT } from '../src/xr/native/structs.ts';
import { CHECK_MS, LINGER_MS, PROBE_MS } from '../src/xr/runtime.ts';
import type { FakeVr } from '../src/xr/fake.ts';
import { APP_KEY, rig, simpleActions, writeActions, type Rig, type Side } from './xr-runtime-helpers.ts';

const SPOT: Mat34 = [1, 0, 0, 0.125, 0, 1, 0, 1.25, 0, 0, 1, -0.75];
const STEP_MS = 500;
const STALL_MS = HEARTBEAT_MS + STEP_MS;   // 不写心跳过这么久，组件已转为停顿

const panel: XrLayer = { key: 'main', source: { panel: 'x.panel' }, place: { space: 'standing', mat: SPOT }, meters: 0.5, shown: true };
const dot = (key: string): XrLayer => ({ ...panel, key, source: { image: 'dot' } });

// 过 ms 毫秒，每 STEP_MS 一次：连着时跑一帧，没连着时 idle()；beating 里的组件每次均写心跳
function pass(r: Rig, ms: number, beating: Side[] = []): void {
  for (let t = 0; t < ms; t += STEP_MS) {
    for (const s of beating) s.beat(r.clock.t);
    if (r.runtime.live) r.frame(STEP_MS);
    else {
      r.clock.t += STEP_MS;
      r.runtime.idle();
    }
  }
}

// 组件写一次心跳，运行时查看到之后再跑一帧
function wake(r: Rig, side: Side): void {
  side.beat(r.clock.t);
  r.frame(CHECK_MS);
  r.frame();
}

const liveKeys = (vr: FakeVr): string[] => vr.overlays.filter(o => !o.destroyed).map(o => o.key);
const activeSets = (vr: FakeVr): number => (vr.args('activate').at(-1)?.[0] as unknown[]).length;
const kindsOf = (side: Side): string[] => side.drain().map(e => e.kind);
const linesOf = (r: Rig, text: string): string[] => r.logs().filter(t => t.includes(text));

test('停顿：心跳 5 秒没变的组件没有悬浮窗口、不激活动作集、不写快照，取用、段、页面的帧、预览着的游玩空间保持不变，别的组件不受影响；心跳再变时按最新的期望状态重建', () => {
  const r = rig(root => [writeActions(root, 'a.one', simpleActions('one'))]);
  const a = r.acquire('a.one');
  const b = r.acquire('b.two');
  a.desire({ layers: [panel, dot('tip')], sets: [{ name: '/actions/one', block: false }] });
  b.desire({ layers: [dot('p')] });
  a.send({ kind: 'preview', room: { standing: [1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0], bounds: [] } });
  r.frame();
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 1, handle: '501', width: 800, height: 400, repaint: 0 });
  r.frame();
  const vr = r.backend.vr ?? assert.fail('没有连接');
  assert.equal(liveKeys(vr).length, 3);
  assert.equal(activeSets(vr), 1);
  a.drain();
  const open = r.ipc.open().length;
  const wanted = r.posts.filter(p => p.t === 'wanted').length;

  pass(r, STALL_MS, [b]);
  assert.deepEqual(liveKeys(vr), [`${APP_KEY}:b.two:p`]);
  assert.equal(activeSets(vr), 0);
  assert.deepEqual(r.logs('warn'), [`a.one: stalled, no heartbeat for ${HEARTBEAT_MS} ms`]);
  assert.deepEqual(r.runtime.users, ['a.one', 'b.two']);
  assert.equal(r.ipc.open().length, open, '段、事件、进程句柄均保留');
  const stalled = a.frame() ?? assert.fail('没有快照');
  assert.deepEqual([stalled.session, Object.keys(stalled.layers)], ['tracking', ['main', 'tip']], '保留停顿前的最后一份快照');
  assert.deepEqual(Object.keys(b.frame()?.layers ?? {}), ['p']);
  // 停顿期间页面交来的帧仍收，写的期望状态在恢复后生效
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 2, handle: '502', width: 640, height: 320, repaint: 0 });
  a.desire({ layers: [panel, dot('other')], sets: [{ name: '/actions/one', block: false }] });
  pass(r, STEP_MS, [b]);
  assert.ok(!r.posts.some(p => p.t === 'release' && p.seq === 2), '帧复制进纹理之前不归还');
  assert.deepEqual(liveKeys(vr), [`${APP_KEY}:b.two:p`]);
  assert.equal(a.frame()?.seq, stalled.seq, '停顿期间不写快照');

  wake(r, a);
  assert.deepEqual(liveKeys(vr), [`${APP_KEY}:b.two:p`, `${APP_KEY}:a.one:main`, `${APP_KEY}:a.one:other`]);
  assert.equal(activeSets(vr), 1);
  const layers = a.frame()?.layers ?? {};
  assert.deepEqual(Object.keys(layers), ['main', 'other']);
  assert.deepEqual([layers['main']?.width, layers['main']?.shown], [640, true], '重建的悬浮窗口贴着停顿期间的最新画面');
  assert.deepEqual(linesOf(r, 'a.one: resumed'), ['a.one: resumed, heartbeat is back']);
  assert.deepEqual(a.drain(), [], '停顿和恢复均没有事件');
  assert.equal(r.posts.filter(p => p.t === 'wanted').length, wanted, '要的页面名单保持不变');
  assert.deepEqual([vr.previewing, vr.args('revert').length], [true, 0]);
});

test('停顿期间 SteamVR 断开又连上：断开、连上的通知仍给，连上后停顿的组件没有悬浮窗口，心跳再变时建出', () => {
  const r = rig();
  const a = r.acquire('a.one');
  const b = r.acquire('b.two');
  a.desire({ layers: [dot('p')] });
  r.frame();
  pass(r, STALL_MS, [b]);
  a.drain();
  r.backend.vr?.emit(EVENT_QUIT);
  r.frame();
  r.backend.up = false;
  assert.equal(r.runtime.live, false);
  pass(r, STEP_MS, [b]);
  r.backend.up = true;
  pass(r, PROBE_MS + STEP_MS, [b]);
  assert.ok(r.runtime.live);
  assert.deepEqual(kindsOf(a), ['disconnected', 'connected']);
  const vr = r.backend.vr ?? assert.fail('没有连接');
  assert.deepEqual(liveKeys(vr), []);
  wake(r, a);
  assert.deepEqual(liveKeys(vr), [`${APP_KEY}:a.one:p`]);
  assert.deepEqual([linesOf(r, ': stalled').length, linesOf(r, ': resumed').length], [1, 1]);
});

test('停顿期间释放取用、重新取用、进程退出：停顿的取用均释放，重新取用的不带停顿，句柄均关闭', () => {
  const r = rig();
  const a = r.acquire('a.one', {}, 501);
  const b = r.acquire('b.two', {}, 502);
  const c = r.acquire('c.three', {}, 503);
  const keep = r.acquire('d.four', {}, 504);
  for (const s of [a, b, c]) s.desire({ layers: [dot('p')] });
  r.frame();
  const vr = r.backend.vr ?? assert.fail('没有连接');
  pass(r, STALL_MS, [keep]);
  assert.equal(linesOf(r, ': stalled').length, 3);
  assert.deepEqual(liveKeys(vr), []);
  const open = r.ipc.open().length;
  r.release('a.one');
  r.ipc.dead.add(502);
  pass(r, STEP_MS, [keep]);
  assert.deepEqual(r.runtime.users, ['c.three', 'd.four']);
  assert.equal(r.ipc.open().length, open - 6);
  const again = r.acquire('c.three', {}, 503);
  assert.equal(r.ipc.open().length, open - 6, '停顿着的段释放、另建一段');
  again.desire({ layers: [dot('q')] });
  r.frame();
  assert.deepEqual(liveKeys(vr), [`${APP_KEY}:c.three:q`]);
  // 唯一的组件停顿着：仍取用着，不断开；主线程转告进程退出时释放，之后才断开
  r.release('d.four');
  pass(r, STALL_MS + LINGER_MS);
  assert.ok(r.runtime.live);
  assert.deepEqual([r.runtime.users, liveKeys(vr)], [['c.three'], []]);
  r.runtime.receive({ t: 'left', pid: 503 });
  r.frame(LINGER_MS);
  assert.equal(r.runtime.live, false);
  assert.deepEqual(r.ipc.open(), []);
});
