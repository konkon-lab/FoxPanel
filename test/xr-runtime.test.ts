import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { encodeDesired } from '../src/shared/xr-codec.ts';
import { HEARTBEAT_MS } from '../src/xr/clients.ts';
import type { Mat34 } from '../src/shared/xr-mat.ts';
import { EVENT_QUIT, EVENT_ROOM_SETUP, EVENT_UNIVERSE_CHANGED, PRIORITY_BLOCK, ROLE_LEFT, ROLE_RIGHT } from '../src/xr/native/structs.ts';
import { CHECK_MS, EYE_MS, LINGER_MS, PROBE_MS, SYNC_FAILS, SYNC_RETRY_MS, toRuntimeOf } from '../src/xr/runtime.ts';
import { FakeGpuLost } from '../src/xr/fake.ts';
import { forgetSpace } from '../src/xr/spaces.ts';
import { APP_KEY, rig, simpleActions, writeActions } from './xr-runtime-helpers.ts';

const HEAD: Mat34 = [1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 1, 0];
const LEFT: Mat34 = [1, 0, 0, -0.2, 0, 1, 0, 1, 0, 0, 1, -0.3];

test('取用：建段、复制进组件的进程并告诉主线程；有人取用时连接，最后一个放掉 2 秒后还没人取用时断开', () => {
  forgetSpace();
  const r = rig();
  const a = r.acquire('a.one');
  const linked = r.posts.find(p => p.t === 'linked');
  assert.ok(linked?.t === 'linked');
  assert.equal(linked.eyes, false);
  assert.equal(linked.size, a.mem.size);
  assert.ok(r.runtime.live, '取用后马上探测并连上');
  assert.deepEqual(r.posts.filter(p => p.t === 'state'), [{ t: 'state', connected: true, headset: '' }]);
  assert.deepEqual(a.drain(), [{ kind: 'connected' }]);
  const b = r.acquire('b.two');
  assert.deepEqual(b.drain(), [{ kind: 'connected' }]);
  r.runtime.receive({ t: 'release', component: 'a.one', lease: 0 });
  assert.deepEqual(r.runtime.users, ['a.one', 'b.two'], '不是当前取用的放掉不理');
  r.release('a.one');
  assert.ok(r.runtime.live, '还有人取用');
  r.release('b.two');
  r.frame(LINGER_MS - 100);
  assert.ok(r.runtime.live, '放掉后等一会儿再断开');
  r.frame(100);
  assert.equal(r.runtime.live, false);
  assert.equal(r.backend.vr?.closed, true);
  assert.equal(r.backend.gpuNow?.disposed, true);
  assert.deepEqual(r.posts.filter(p => p.t === 'state').at(-1), { t: 'state', connected: false, headset: '' });
  // 两个组件的段、事件、进程句柄都放掉了
  assert.equal(r.ipc.closed.length, 6);
  assert.deepEqual(r.ipc.open(), []);
});

test('取用：进程的创建时间对不上、打不开、复制不进去时回 failed，不连接', () => {
  const r = rig();
  r.ipc.processes.set(7, 1n);
  r.runtime.receive({ t: 'acquire', component: 'a.one', lease: 1, pid: 7, created: '2', options: {} });
  r.runtime.receive({ t: 'acquire', component: 'a.two', lease: 2, pid: 8, created: '2', options: {} });
  r.ipc.refuse = true;
  r.runtime.receive({ t: 'acquire', component: 'a.three', lease: 3, pid: 7, created: '1', options: {} });
  assert.deepEqual(r.posts.filter(p => p.t === 'failed').map(p => p.t === 'failed' && `${p.component} ${p.lease}`), ['a.one 1', 'a.two 2', 'a.three 3']);
  assert.equal(r.runtime.live, false);
  assert.equal(r.backend.vrs.length, 0);
  // 建了一半的段和事件都放掉
  assert.equal(r.ipc.closed.length, 4);
  assert.deepEqual(r.ipc.open(), []);
  assert.deepEqual(r.ipc.closedIn, []);
  // 段复制进去了、事件没复制进去：关掉已复制进对方进程的段
  r.ipc.refuse = false;
  r.ipc.refuseAfter = 1;
  r.runtime.receive({ t: 'acquire', component: 'a.four', lease: 4, pid: 7, created: '1', options: {} });
  assert.equal(r.ipc.closedIn.length, 1);
  assert.deepEqual([r.ipc.open(), r.ipc.open(7)], [[], []]);
  assert.equal(r.posts.filter(p => p.t === 'failed').length, 4);
});

test('取用：同一个组件再取用时放掉原来的段；要眼睛图像的才有大图区', () => {
  const r = rig();
  const first = r.acquire('a.one');
  const second = r.acquire('a.one', { eyes: true });
  assert.notEqual(first.mem, second.mem);
  assert.ok(second.eyes);
  assert.deepEqual(r.runtime.users, ['a.one']);
  assert.ok(r.runtime.live);
  // 唯一的组件放掉再取用：不断开 SteamVR
  r.release('a.one');
  r.frame(LINGER_MS / 2);
  r.acquire('a.one');
  r.frame(LINGER_MS);
  assert.ok(r.runtime.live);
  assert.equal(r.backend.vrs.length, 1);
});

test('断开后按探测间隔重连，不马上重连(时钟不在 0 附近)', () => {
  const r = rig();
  r.clock.t = 5_000_000;
  const a = r.acquire('a.one');
  const vr = r.backend.vr ?? assert.fail('没有连接');
  vr.emit(EVENT_QUIT);
  r.frame();
  assert.equal(r.runtime.live, false);
  const later = (ms: number): void => {
    r.clock.t += ms;
    a.beat(r.clock.t);
    r.runtime.idle();
  };
  later(1000);
  assert.equal(r.runtime.live, false, '一秒后还没重连');
  assert.equal(r.backend.vrs.length, 1);
  later(PROBE_MS - 1000);
  assert.ok(r.runtime.live);
  assert.equal(r.backend.vrs.length, 2);
});

test('没连上时：SteamVR 没在运行就每 3 秒探测一次；连接失败同样的原因只记一次', () => {
  const r = rig();
  r.backend.up = false;
  const a = r.acquire('a.one');
  assert.equal(r.runtime.live, false);
  r.backend.up = true;
  r.backend.connectError = 'boom';
  const later = (ms: number): void => {
    r.clock.t += ms;
    a.beat(r.clock.t);
    r.runtime.idle();
  };
  later(1000);
  assert.equal(r.logs('error').length, 0, '不到 3 秒不探测');
  later(PROBE_MS);
  later(PROBE_MS);
  assert.deepEqual(r.logs('error'), ['boom']);
  r.backend.connectError = null;
  later(PROBE_MS);
  assert.ok(r.runtime.live);
});

test('没连上时：要结果的指令按没有回，图像照存', () => {
  const r = rig();
  r.backend.up = false;
  const a = r.acquire('a.one', { eyes: true });
  a.drain();
  a.send({ kind: 'room', request: 1 });
  a.send({ kind: 'commit', request: 2 });
  a.send({ kind: 'hit', request: 3, layer: 'x', source: [0, 0, 0], dir: [0, 0, -1], space: 'standing' });
  a.send({ kind: 'eye', request: 4, eye: 0, box: { left: 0, top: 0, right: 2, bottom: 2 }, space: 'standing' });
  a.send({ kind: 'image', name: 'dot', width: 1, height: 1, pixels: new Uint8Array([1, 2, 3, 4]) });
  r.clock.t += 1000;
  r.runtime.idle();
  assert.deepEqual(a.drain(), [
    { kind: 'room', request: 1, room: null }, { kind: 'commit', request: 2, ok: false }, { kind: 'hit', request: 3, hit: null }, { kind: 'eye', request: 4, eye: null },
  ]);
  assert.equal(a.frame()?.session, 'off');
});

test('快照：每帧写给每个组件；姿态按它要的空间给，手柄带设备序号、模型和指尖；frames 为假的只在有事件时叫醒', () => {
  forgetSpace();
  const r = rig();
  r.backend.setup = vr => {
    vr.hz = 120;
    vr.model = 'Index';
    vr.setPose(0, HEAD);
    vr.setPose(3, LEFT);
    vr.setRole(ROLE_LEFT, 3);
    vr.setTip(3, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -0.05]);
    vr.setModel(3, 'knuckles_left');
  };
  const a = r.acquire('a.one', { spaces: ['standing', 'raw'] });
  const quiet = r.acquire('b.two', { frames: false });
  const before = r.ipc.signals.length;
  r.frame();
  const f = a.frame();
  assert.ok(f);
  assert.equal(f.seq, 1);
  assert.equal(f.hz, 120);
  assert.equal(f.session, 'tracking');
  assert.equal(f.headset, 'Index');
  assert.equal(f.time, 1_700_000_000_000 + r.clock.t);
  assert.deepEqual(Object.keys(f.poses).sort(), ['raw', 'standing']);
  assert.equal(f.poses.standing?.head.valid, true);
  assert.deepEqual([...(f.poses.standing?.head.mat ?? [])].map(v => Math.round(v * 100) / 100), HEAD);
  assert.equal(f.poses.standing?.left.valid, true);
  assert.equal(f.poses.standing?.right.valid, false, '右手没有设备');
  assert.deepEqual(f.controllers.left && { ...f.controllers.left, tip: f.controllers.left.tip?.map(v => Math.round(v * 100) / 100) }, { index: 3, model: 'knuckles_left', tip: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -0.05] });
  assert.equal(f.controllers.right, null);
  assert.deepEqual(Object.keys(quiet.frame()?.poses ?? {}), ['standing']);
  // a 每帧叫醒，b 没事件不叫
  assert.equal(r.ipc.signals.length - before, 1);
  const vr = r.backend.vr ?? assert.fail('没有连接');
  vr.emit(EVENT_ROOM_SETUP);
  vr.emit(EVENT_UNIVERSE_CHANGED);
  r.frame();
  assert.equal(r.ipc.signals.length - before, 3);
  assert.deepEqual(quiet.drain(), [{ kind: 'connected' }, { kind: 'roomSetup' }], 'SteamVR 的追踪空间事件不直接转给组件');
  // 头显的追踪空间编号：第一次看到只记下，换成另一个时发 universe
  vr.universe = 3n;
  r.frame();
  assert.deepEqual(quiet.drain(), []);
  vr.universe = 4n;
  r.frame();
  assert.deepEqual(quiet.drain(), [{ kind: 'universe' }]);
});

test('快照：手柄的指尖只在设备换了时取，取不到时隔一秒再取并记一行', () => {
  const r = rig();
  r.backend.setup = vr => {
    vr.setPose(0, HEAD);
    vr.setRole(ROLE_RIGHT, 4);
    vr.setPose(4, LEFT);
  };
  const a = r.acquire('a.one');
  r.frame();
  r.frame();
  assert.equal(a.frame()?.controllers.right?.model, 'fake_controller');
  const tips = (): number => r.backend.vr?.args('tip').length ?? 0;
  assert.equal(tips(), 1);
  r.frame(1000);
  assert.equal(tips(), 2);
  assert.deepEqual(r.logs('warn').filter(t => t.includes('tip')), ['right controller fake_controller has no tip']);
  r.backend.vr?.setTip(4, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
  r.frame(1000);
  r.frame(1000);
  assert.equal(tips(), 3);
  // 换了一只没报模型名的手柄：不沿用旧设备的模型名
  r.backend.vr?.setPose(6, LEFT);
  r.backend.vr?.setModel(6, '');
  r.backend.vr?.setRole(ROLE_RIGHT, 6);
  r.frame();
  assert.equal(a.frame()?.controllers.right?.model, '');
});

test('期望状态：写坏的一份丢掉并记一行(同样的只记一次)，沿用上一份', () => {
  const r = rig();
  const a = r.acquire('a.one');
  const layer = { key: 'p', source: { image: 'dot' }, place: { space: 'standing' as const, mat: HEAD }, meters: 0.1, shown: true };
  a.desire({ layers: [layer] });
  r.frame();
  assert.equal(r.backend.vr?.overlays.length, 1);
  const bad = encodeDesired({ layers: [layer, layer], sets: [] });
  a.desireRaw(bad);
  r.frame();
  a.desireRaw(bad);
  r.frame();
  assert.equal(r.logs('warn').filter(t => t.includes('desired state dropped')).length, 1);
  assert.equal(r.backend.vr?.overlays.filter(o => !o.destroyed).length, 1);
});

test('指令：求交按组件给的键找悬浮窗口，射线换成单位向量，交点按距离算回请求的空间', () => {
  forgetSpace();
  const r = rig();
  r.backend.setup = vr => {
    vr.setPose(0, HEAD);
    vr.hit = (_o, _source, dir) => ({ u: 0.25, v: 0.75, distance: 2 * Math.hypot(...dir) });
  };
  const a = r.acquire('a.one');
  a.desire({ layers: [{ key: 'board', source: { image: 'x' }, place: { space: 'standing', mat: HEAD }, meters: 1, shown: true }] });
  a.send({ kind: 'hit', request: 9, layer: 'board', source: [0, 1, 0], dir: [0, 0, -3], space: 'standing' });
  a.send({ kind: 'hit', request: 10, layer: 'nope', source: [0, 1, 0], dir: [0, 0, -1], space: 'standing' });
  a.drain();
  r.frame();
  assert.deepEqual(a.drain(), [{ kind: 'hit', request: 9, hit: { u: 0.25, v: 0.75, point: [0, 1, -2] } }, { kind: 'hit', request: 10, hit: null }]);
  const [, origin, , dir] = r.backend.vr?.args('intersect')[0] ?? [];
  assert.equal(origin, 'standing');
  assert.deepEqual(dir, [0, 0, -1]);
});

test('指令：游玩空间读、预览、写入、还原；组件放掉时还在预览就还原并收起', () => {
  const r = rig();
  const a = r.acquire('a.one');
  const vr = r.backend.vr;
  assert.ok(vr);
  vr.live = { standing: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0], bounds: [[[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]] };
  a.drain();
  a.send({ kind: 'room', request: 1 });
  r.frame();
  const room = a.drain()[0];
  assert.ok(room?.kind === 'room' && room.room);
  assert.deepEqual(room.room.standing, [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0]);
  assert.deepEqual(room.room.bounds, [[[1, 0, 0], [2, 0, 0], [2, 0, 1], [1, 0, 1]]], '安全边界换到原始空间');
  const moved = { standing: [1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0], bounds: [] };
  a.send({ kind: 'preview', room: moved });
  r.frame();
  assert.equal(vr.previewing, true);
  assert.deepEqual(vr.working?.standing, moved.standing);
  assert.deepEqual(vr.working?.bounds, [[[-1, 0, 0], [0, 0, 0], [0, 0, 1], [-1, 0, 1]]], '没给边界时墙留在真实房间里');
  a.send({ kind: 'commit', request: 2 });
  r.frame();
  assert.deepEqual(a.drain(), [{ kind: 'commit', request: 2, ok: true }]);
  assert.deepEqual(vr.live.standing, moved.standing);
  assert.equal(vr.previewing, false);
  // 原点不是刚体变换的预览不做
  a.send({ kind: 'preview', room: { standing: [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], bounds: [] } });
  r.frame();
  assert.equal(vr.previewing, false);
  assert.ok(r.logs('warn').some(t => t.includes('not a rigid transform')));
  // 再预览(边界在原始空间里，换回新原点下)，组件放掉时兜底还原
  a.send({ kind: 'preview', room: { standing: [1, 0, 0, 3, 0, 1, 0, 0, 0, 0, 1, 0], bounds: [[[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]] } });
  r.frame();
  assert.equal(vr.previewing, true);
  assert.deepEqual(vr.working?.bounds, [[[-3, 0, 0], [-2, 0, 0], [-2, 0, 1], [-3, 0, 1]]]);
  r.acquire('b.keep');
  r.release('a.one');
  assert.equal(vr.previewing, false);
  assert.equal(vr.working, null);
  assert.deepEqual(vr.live.standing, moved.standing);
});

test('指令：组件预览着游玩空间时断开，断开前还原；revert 之后不再兜底', () => {
  const r = rig();
  const a = r.acquire('a.one');
  const vr = r.backend.vr;
  assert.ok(vr);
  a.send({ kind: 'preview', room: { standing: [1, 0, 0, 3, 0, 1, 0, 0, 0, 0, 1, 0], bounds: [] } });
  r.frame();
  a.send({ kind: 'revert' });
  r.frame();
  const reverts = vr.args('revert').length;
  vr.emit(EVENT_QUIT);
  r.frame();
  assert.equal(vr.args('revert').length, reverts, 'revert 之后不再兜底');
  assert.equal(r.runtime.live, false);
  // 再连上、预览、SteamVR 退出：先还原
  r.clock.t += PROBE_MS;
  r.runtime.idle();
  const vr2 = r.backend.vr;
  assert.ok(vr2 && vr2 !== vr);
  a.send({ kind: 'preview', room: { standing: [1, 0, 0, 3, 0, 1, 0, 0, 0, 0, 1, 0], bounds: [] } });
  r.frame();
  vr2.fail('dashboard', 'lost');
  r.frame();
  assert.equal(vr2.previewing, false);
  assert.equal(vr2.closed, true);
  assert.ok(a.drain().some(e => e.kind === 'disconnected'));
  assert.equal(a.frame()?.session, 'off');
});

test('指令：振动和绑定界面只认组件自己声明的动作和动作集', () => {
  const r = rig(root => [writeActions(root, 'a.one', simpleActions('one'))]);
  const a = r.acquire('a.one');
  a.send({ kind: 'pulse', hand: 'left', action: '/actions/one/out/Buzz', seconds: 0.1, strength: 0.5 });
  a.send({ kind: 'pulse', hand: 'left', action: '/actions/one/in/Click', seconds: 0.1, strength: 0.5 });
  a.send({ kind: 'bindings', set: '/actions/one' });
  a.send({ kind: 'bindings', set: '/actions/main' });
  r.frame();
  const vr = r.backend.vr;
  assert.ok(vr);
  const pulses = vr.args('pulse');
  assert.equal(pulses.length, 1);
  assert.equal(vr.nameOf(pulses[0]?.[0] as number), '/actions/one/out/Buzz');
  assert.equal(vr.nameOf(pulses[0]?.[1] as number), '/user/hand/left');
  const opened = vr.args('openBindings');
  assert.equal(opened.length, 1);
  assert.equal(opened[0]?.[0], APP_KEY);
  assert.ok(r.logs('warn').some(t => t.includes('/actions/main, which it did not declare')));
  assert.ok(r.logs('warn').some(t => t.includes('not its vibration action')));
});

test('指令：同一帧里写的动作集先激活，再执行振动', () => {
  const r = rig(root => [writeActions(root, 'a.one', simpleActions('one'))]);
  const a = r.acquire('a.one');
  r.frame();
  const vr = r.backend.vr ?? assert.fail('没有连接');
  a.desire({ sets: [{ name: '/actions/one', block: false }] });
  a.send({ kind: 'pulse', hand: 'right', action: '/actions/one/out/Buzz', seconds: 0.1, strength: 1 });
  vr.calls.length = 0;
  r.frame();
  const order = vr.calls.map(c => c.name).filter(n => n === 'activate' || n === 'pulse');
  assert.deepEqual(order, ['activate', 'pulse']);
  assert.deepEqual(vr.args('activate').map(args => (args[0] as unknown[]).length), [1]);
});

test('动作：激活组件期望的动作集(挡住游戏的用最高优先级)，快照里给它声明的动作在两只手上的读数', () => {
  const r = rig(root => [writeActions(root, 'a.one', simpleActions('one')), writeActions(root, 'b.two', simpleActions('two'))]);
  const a = r.acquire('a.one');
  const b = r.acquire('b.two');
  a.desire({ sets: [{ name: '/actions/one', block: true }] });
  b.desire({ sets: [{ name: '/actions/one', block: false }] });
  const vr = r.backend.vr;
  assert.ok(vr);
  vr.press('/actions/one/in/Click', '/user/hand/right', true);
  vr.tilt('/actions/one/in/Stick', '/user/hand/left', 0.5, -0.25);
  r.frame();
  assert.deepEqual(vr.activeSets, ['/actions/one']);
  const activated = vr.args('activate').at(-1)?.[0] as { priority: number }[];
  assert.equal(activated[0]?.priority, PRIORITY_BLOCK);
  const f = a.frame();
  assert.ok(f);
  assert.deepEqual(Object.keys(f.actions), ['/actions/one/in/Click', '/actions/one/in/Stick']);
  assert.equal(f.actions['/actions/one/in/Click']?.right.down, true);
  assert.equal(f.actions['/actions/one/in/Click']?.right.changed, true);
  assert.equal(f.actions['/actions/one/in/Click']?.left.down, false);
  assert.equal(f.actions['/actions/one/in/Stick']?.left.x, 0.5);
  assert.equal(f.actions['/actions/one/in/Stick']?.left.y, -0.25);
  // b 的动作集没激活，读数都没绑定
  assert.equal(b.frame()?.actions['/actions/two/in/Click']?.left.bound, false);
});

test('眼睛图像：读回不阻塞，做完写进组件的大图区并带视锥、眼睛相对头显和头显姿态；超时、没要 eyes 的按没有回', () => {
  forgetSpace();
  const r = rig();
  r.backend.setup = vr => vr.setPose(0, HEAD);
  const a = r.acquire('a.one', { eyes: true });
  const plain = r.acquire('b.two');
  a.drain();
  plain.drain();
  const gpu = (): NonNullable<typeof r.backend.gpuNow> => r.backend.gpuNow ?? assert.fail('没有显卡设备');
  gpu().busy = true;
  a.send({ kind: 'eye', request: 5, eye: 1, box: { left: 2, top: 3, right: 6, bottom: 5 }, space: 'standing' });
  plain.send({ kind: 'eye', request: 6, eye: 0, box: { left: 0, top: 0, right: 2, bottom: 2 }, space: 'standing' });
  r.frame();
  assert.deepEqual(plain.drain(), [{ kind: 'eye', request: 6, eye: null }]);
  assert.deepEqual(a.drain(), []);
  gpu().busy = false;
  r.frame();
  const got = a.drain()[0];
  assert.ok(got?.kind === 'eye' && got.eye);
  const e = got.eye;
  assert.deepEqual({ eye: e.eye, box: e.box, width: e.width, height: e.height }, { eye: 1, box: { left: 2, top: 3, right: 6, bottom: 5 }, width: 64, height: 48 });
  assert.equal(e.head.valid, true);
  assert.ok(Math.abs((e.eyeToHead[3] ?? 0) - 0.032) < 1e-6);
  assert.ok(Math.abs(e.frustum.top + 1.1) < 1e-6);
  const pixels = a.eyes?.read(e.slot, e.slotSeq, new Uint8Array(4 * 2 * 4));
  assert.ok(pixels);
  assert.equal(pixels.length, 32);
  assert.equal(pixels[5], 5);
  // 用过的都放掉
  assert.deepEqual(gpu().live().filter(o => o.kind !== 'texture' || o.frames.length > 0), []);
  assert.equal(r.backend.vr?.eyeViews.size, 0);
  // 超时
  gpu().busy = true;
  a.send({ kind: 'eye', request: 7, eye: 0, box: { left: 0, top: 0, right: 2, bottom: 2 }, space: 'standing' });
  r.frame();
  r.frame(EYE_MS);
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 7, eye: null }]);
  assert.equal(r.backend.vr?.eyeViews.size, 0);
  // 取不到镜像纹理：记一次
  const vr = r.backend.vr;
  assert.ok(vr);
  vr.mirrorCode = 106;
  a.send({ kind: 'eye', request: 8, eye: 0, box: { left: 0, top: 0, right: 2, bottom: 2 }, space: 'standing' });
  r.frame();
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 8, eye: null }]);
  assert.ok(r.logs('warn').includes('eye image is not available: 106'));
});

test('眼睛图像：同一帧做完的几次读回，大图区的槽都没读完时留到组件读完再写；一直没读完的到时按没有回', () => {
  forgetSpace();
  const r = rig();
  r.backend.setup = vr => vr.setPose(0, HEAD);
  const a = r.acquire('a.one', { eyes: true });
  a.drain();
  const box = { left: 0, top: 0, right: 2, bottom: 2 };
  for (const request of [1, 2, 3, 4]) a.send({ kind: 'eye', request, eye: 0, box, space: 'standing' });
  r.frame();
  r.frame();
  const first = a.drain();
  assert.deepEqual(first.map(e => e.kind === 'eye' && e.request), [1, 2, 3]);
  const slots = first.map(e => (e.kind === 'eye' && e.eye ? e.eye.slot : -1));
  assert.equal(new Set(slots).size, 3);
  r.frame();
  assert.deepEqual(a.drain(), []);
  // 等槽的第四份：像素已在内存里，镜像纹理、读回纹理和查询都已放掉
  const gpu = r.backend.gpuNow ?? assert.fail('没有显卡设备');
  assert.deepEqual(gpu.live().filter(o => o.kind === 'staging' || o.kind === 'query'), []);
  assert.equal(r.backend.vr?.eyeViews.size, 0);
  // 组件读完第一份：第四份写进那一槽
  const one = first[0];
  assert.ok(one?.kind === 'eye' && one.eye);
  assert.ok(a.eyes?.read(one.eye.slot, one.eye.slotSeq, new Uint8Array(16)));
  r.frame();
  const fourth = a.drain()[0];
  assert.ok(fourth?.kind === 'eye' && fourth.request === 4 && fourth.eye);
  assert.equal(fourth.eye.slot, one.eye.slot);
  // 都没读：下一次读回到时按没有回
  a.send({ kind: 'eye', request: 5, eye: 0, box, space: 'standing' });
  r.frame();
  r.frame(EYE_MS);
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 5, eye: null }]);
  assert.deepEqual(r.logs('warn'), [`a.one eye image read back but dropped: no eye slot was free in ${EYE_MS} ms`]);
});

test('眼睛图像：读回途中显卡设备丢了，做完的那一次只收尾一次，没做完的按没有回；开始读回后出错时放掉暂存纹理', () => {
  forgetSpace();
  const r = rig();
  r.backend.setup = vr => vr.setPose(0, HEAD);
  const a = r.acquire('a.one', { eyes: true });
  a.drain();
  const gpu = r.backend.gpuNow ?? assert.fail('没有显卡设备');
  const vr = r.backend.vr ?? assert.fail('没有连接');
  // 视锥取不到：这一次按没有回，用到的都放掉
  vr.fail('frustum', 'no frustum');
  a.send({ kind: 'eye', request: 1, eye: 0, box: { left: 0, top: 0, right: 2, bottom: 2 }, space: 'standing' });
  r.frame();
  vr.fail('frustum', null);
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 1, eye: null }]);
  assert.deepEqual(gpu.live().filter(o => o.kind === 'staging' || o.kind === 'query'), []);
  assert.equal(vr.eyeViews.size, 0);
  // 两次读回：第一次做完后设备丢了
  gpu.busy = true;
  a.send({ kind: 'eye', request: 2, eye: 0, box: { left: 0, top: 0, right: 2, bottom: 2 }, space: 'standing' });
  a.send({ kind: 'eye', request: 3, eye: 1, box: { left: 0, top: 0, right: 2, bottom: 2 }, space: 'standing' });
  r.frame();
  gpu.busy = false;
  const done = gpu.done.bind(gpu);
  let polls = 0;
  gpu.done = (query: unknown): boolean => {
    if (++polls === 2) throw new FakeGpuLost('lost');
    return done(query);
  };
  r.frame();
  assert.equal(r.runtime.live, false);
  const replies = a.drain().filter(e => e.kind === 'eye');
  assert.deepEqual(replies.map(e => e.kind === 'eye' && [e.request, e.eye !== null]), [[2, true], [3, false]]);
  const released = gpu.args('release').map(([o]) => o).filter(o => o !== null && o !== undefined);
  assert.equal(new Set(released).size, released.length, '没有放掉两次的');
  assert.deepEqual(gpu.objects.filter(o => o.kind === 'staging' && !o.released), []);
});

test('一帧出错：断开，这一帧取出了的等结果的指令(执行到一半的、还没执行的、等着求交的)都按没有回，各回一次', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.drain();
  const vr = r.backend.vr ?? assert.fail('没有连接');
  a.send({ kind: 'hit', request: 1, layer: 'x', source: [0, 0, 0], dir: [0, 0, -1], space: 'standing' });
  a.send({ kind: 'commit', request: 2 });
  a.send({ kind: 'room', request: 3 });
  a.send({ kind: 'commit', request: 4 });
  vr.fail('standing', 'boom');
  r.frame();
  assert.equal(r.runtime.live, false);
  const results = a.drain().filter(e => e.kind !== 'disconnected');
  assert.deepEqual(results, [
    { kind: 'commit', request: 2, ok: true },
    { kind: 'hit', request: 1, hit: null },
    { kind: 'room', request: 3, room: null },
    { kind: 'commit', request: 4, ok: false },
  ]);
});

test('组件死了：主线程转告的进程停了、进程句柄有信号、心跳 5 秒没变，三路都收回它的悬浮窗口并放掉段', () => {
  const r = rig();
  const layer = { key: 'p', source: { image: 'dot' }, place: { space: 'standing' as const, mat: HEAD }, meters: 0.1, shown: true };
  const a = r.acquire('a.one', {}, 501);
  const b = r.acquire('b.two', {}, 502);
  const c = r.acquire('c.three', {}, 503);
  const keep = r.acquire('d.four', {}, 504);
  for (const s of [a, b, c, keep]) s.desire({ layers: [layer] });
  r.frame();
  const vr = r.backend.vr;
  assert.ok(vr);
  assert.equal(vr.overlays.filter(o => !o.destroyed).length, 4);
  r.runtime.receive({ t: 'left', pid: 501 });
  assert.deepEqual(r.runtime.users, ['b.two', 'c.three', 'd.four']);
  r.ipc.dead.add(502);
  r.frame(CHECK_MS);
  assert.deepEqual(r.runtime.users, ['c.three', 'd.four']);
  // c 不跳心跳，d 每 500 ms 跳一次
  for (let t = 0; t <= HEARTBEAT_MS; t += 500) {
    keep.beat(t + 1);
    r.frame(500);
  }
  assert.deepEqual(r.runtime.users, ['d.four']);
  assert.deepEqual(vr.overlays.filter(o => !o.destroyed).map(o => o.key), [`${APP_KEY}:d.four:p`]);
  assert.ok(r.logs('warn').some(t => t.startsWith('c.three dropped, no heartbeat')));
  // 没连着时也判
  r.release('d.four');
  const e = r.acquire('e.five', {}, 505);
  e.beat(1);
  r.backend.vr?.emit(EVENT_QUIT);
  r.frame();
  assert.equal(r.runtime.live, false);
  r.backend.up = false;
  r.ipc.dead.add(505);
  r.clock.t += 1000;
  r.runtime.idle();
  assert.deepEqual(r.runtime.users, []);
});

test('事件队列满了：补一条「事件溢出」，记一行', () => {
  const r = rig();
  const a = r.acquire('a.one');
  for (let i = 0; i < 20000; i++) {
    a.send({ kind: 'hit', request: i, layer: 'none', source: [0, 0, 0], dir: [0, 0, -1], space: 'standing' });
    if (i % 2000 === 1999) r.frame();
  }
  r.frame();
  assert.ok(r.logs('warn').includes('a.one event queue is full'));
  const got = a.drain();
  assert.ok(got.length > 0);
  r.frame();
  const next = a.drain();
  assert.equal(next[0]?.kind, 'overflow');
});

test('WaitFrameSync 出错时这一帧用计时器补、下一帧再试；连续出错 30 次后这次连接改用计时器按刷新率定拍', () => {
  const r = rig();
  r.backend.setup = vr => {
    vr.syncError = 3;
    vr.hz = 200;
  };
  r.acquire('a.one');
  const vr = r.backend.vr ?? assert.fail('没有连接');
  const frame = 1000 / 144;
  r.frame();
  vr.syncError = 0;
  r.frame();
  assert.equal(vr.args('waitSync').length, 2);
  assert.equal(r.backend.slept, frame, '只补出错的那一帧');
  assert.deepEqual(r.logs('warn'), []);
  vr.syncError = 3;
  for (let i = 0; i < SYNC_FAILS + 2; i++) r.frame();
  assert.equal(vr.args('waitSync').length, 2 + SYNC_FAILS);
  assert.ok(Math.abs(r.backend.slept - (SYNC_FAILS + 3) * frame) < 1e-6);
  assert.deepEqual(r.logs('warn'), [`WaitFrameSync failed ${SYNC_FAILS} times in a row (last 3), pacing by timer`]);
});

test('计时器定拍时每 5 秒再试一次 WaitFrameSync，最多等一帧；成了回到它定拍，再连续出错 30 次又改用计时器', () => {
  const r = rig();
  r.backend.setup = vr => {
    vr.syncError = 34;
    vr.hz = 90;
  };
  const a = r.acquire('a.one');
  const frame = (ms?: number): void => {
    a.beat(r.clock.t + (ms ?? 11));
    r.frame(ms);
  };
  const vr = r.backend.vr ?? assert.fail('没有连接');
  for (let i = 0; i < SYNC_FAILS; i++) frame();
  assert.equal(vr.args('waitSync').length, SYNC_FAILS);
  frame(SYNC_RETRY_MS - 1);
  assert.equal(vr.args('waitSync').length, SYNC_FAILS, '没到时候不试');
  frame(1);
  assert.deepEqual(vr.args('waitSync').slice(SYNC_FAILS), [[12]], '再试时最多等一帧(90 Hz 取整到 12 毫秒)');
  for (let i = 0; i < 10; i++) frame();
  assert.equal(vr.args('waitSync').length, SYNC_FAILS + 1, '没成：下一次在 5 秒后');
  vr.syncError = 0;
  frame(SYNC_RETRY_MS);
  frame();
  assert.deepEqual(vr.args('waitSync').slice(SYNC_FAILS + 1), [[12], [100]], '成了之后每帧照常等');
  assert.deepEqual(r.logs('info').filter(t => t.startsWith('WaitFrameSync')), ['WaitFrameSync works again, pacing by the compositor']);
  vr.syncError = 34;
  for (let i = 0; i < SYNC_FAILS; i++) frame();
  assert.equal(r.logs('warn').length, 2);
});

test('显卡设备丢了：断开，按探测间隔重连', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.desire({ layers: [{ key: 'p', source: { panel: 'x.panel' }, place: { space: 'standing', mat: HEAD }, meters: 1, shown: true }] });
  r.frame();
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 1, handle: '77', width: 10, height: 10 });
  const gpu = r.backend.gpuNow;
  assert.ok(gpu);
  gpu.lost = true;
  r.frame();
  assert.equal(r.runtime.live, false);
  assert.ok(r.logs('error').some(t => t.startsWith('display adapter lost')));
  assert.ok(r.posts.some(p => p.t === 'release' && p.seq === 1), '手里的帧还掉');
  r.clock.t += PROBE_MS;
  r.runtime.idle();
  assert.ok(r.runtime.live);
});

test('应用身份：写 xr/app.vrmanifest；没登记过时登记并设随 SteamVR 启动，登记过的只更新清单；认领本进程、设合成的动作清单', () => {
  const r = rig(() => [], { args: 'D:/app' });
  r.acquire('a.one');
  const vr = r.backend.vr;
  assert.ok(vr);
  const file = path.join(r.dir, 'data', 'xr', 'app.vrmanifest');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as { applications: Record<string, unknown>[] };
  const app = manifest.applications[0];
  assert.equal(app?.['app_key'], APP_KEY);
  assert.equal(app?.['binary_path_windows'], 'C:/app/app.exe');
  assert.equal(app?.['arguments'], 'D:/app');
  assert.equal(app?.['action_manifest_path'], path.join(r.dir, 'data', 'xr', 'actions.json'));
  assert.deepEqual(vr.args('addManifest'), [[file]]);
  assert.deepEqual(vr.args('autoLaunch'), [[APP_KEY]]);
  assert.deepEqual(vr.args('identify'), [[4242, APP_KEY]]);
  assert.deepEqual(vr.args('setManifest'), [[path.join(r.dir, 'data', 'xr', 'actions.json')]]);
  // 再连一次：登记过了，不再设自动启动
  r.backend.setup = next => next.apps.add(APP_KEY);
  vr.emit(EVENT_QUIT);
  r.frame();
  r.clock.t += PROBE_MS;
  r.runtime.idle();
  assert.equal(r.backend.vrs.length, 2);
  // 两次连接的调用记在同一处
  assert.deepEqual(r.backend.vr?.args('addManifest'), [[file], [file]]);
  assert.deepEqual(r.backend.vr?.args('autoLaunch'), [[APP_KEY]]);
});

test('动作清单：装着的组件变了、清单变了时断开并马上重连，连接后先设动作清单；没变时不断开', () => {
  const r = rig(root => [writeActions(root, 'a.one', simpleActions('one'))]);
  r.acquire('a.one');
  assert.equal(r.backend.vrs.length, 1);
  const two = writeActions(r.dir, 'b.two', simpleActions('two'));
  const one = { component: 'a.one', dir: path.join(r.dir, 'a.one') };
  r.runtime.receive({ t: 'fragments', fragments: [one] });
  assert.ok(r.runtime.live, '没变');
  r.runtime.receive({ t: 'fragments', fragments: [one, two] });
  assert.equal(r.runtime.live, false);
  r.clock.t += 1;
  r.runtime.idle();
  assert.equal(r.backend.vrs.length, 2);
  const manifest = JSON.parse(fs.readFileSync(path.join(r.dir, 'data', 'xr', 'actions.json'), 'utf8')) as { action_sets: { name: string }[] };
  assert.deepEqual(manifest.action_sets.map(s => s.name), ['/actions/one', '/actions/two']);
  // 连接时设动作清单在取任何动作句柄之前
  const names = r.backend.calls.filter(c => c.on === 'vr').map(c => c.name);
  const second = names.lastIndexOf('setManifest');
  assert.ok(second > 0 && names.indexOf('handle', second) > second);
});

test('收尾：stop 断开、放掉全部组件，回 stopped，手里的帧不逐个还(主线程在线程退出后统一释放)，之后的消息不理', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.desire({ layers: [{ key: 'p', source: { panel: 'x.panel' }, place: { space: 'standing', mat: HEAD }, meters: 1, shown: true }] });
  r.frame();
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 3, handle: '9', width: 4, height: 4 });
  r.runtime.receive({ t: 'stop' });
  assert.ok(r.runtime.done);
  assert.equal(r.runtime.live, false);
  assert.equal(r.posts.at(-1)?.t, 'stopped');
  assert.ok(!r.posts.some(p => p.t === 'release'));
  const n = r.posts.length;
  r.release('a.one');
  r.runtime.idle();
  assert.equal(r.posts.length, n);
});

test('出错收尾：abort 断开、放掉段，手里的帧不逐个还，不回 stopped', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.desire({ layers: [{ key: 'p', source: { panel: 'x.panel' }, place: { space: 'standing', mat: HEAD }, meters: 1, shown: true }] });
  r.frame();
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 3, handle: '9', width: 4, height: 4 });
  const closed = r.ipc.closed.length;
  r.runtime.abort();
  assert.ok(r.runtime.done);
  assert.equal(r.backend.vr?.closed, true);
  assert.equal(r.ipc.closed.length, closed + 3);
  assert.ok(!r.posts.some(p => p.t === 'release' || p.t === 'stopped'));
});

test('主线程的消息收窄：缺字段、类型不对的为 null', () => {
  assert.deepEqual(toRuntimeOf({ t: 'acquire', component: 'a.b', lease: 2, pid: 3, created: '9', options: { eyes: true, spaces: ['raw', 'nope'] } }),
    { t: 'acquire', component: 'a.b', lease: 2, pid: 3, created: '9', options: { spaces: ['raw'], frames: true, eyes: true } });
  assert.equal(toRuntimeOf({ t: 'acquire', component: 'a.b', lease: 2, pid: -1, created: '9' }), null);
  assert.equal(toRuntimeOf({ t: 'acquire', component: 'a.b', pid: 3, created: '9' }), null);
  assert.deepEqual(toRuntimeOf({ t: 'release', component: 'a.b', lease: 2 }), { t: 'release', component: 'a.b', lease: 2 });
  assert.equal(toRuntimeOf({ t: 'release', component: 'a.b' }), null);
  assert.deepEqual(toRuntimeOf({ t: 'frame', id: 'p', seq: 1, handle: '5', width: 2, height: 3 }), { t: 'frame', id: 'p', seq: 1, handle: '5', width: 2, height: 3 });
  assert.equal(toRuntimeOf({ t: 'frame', id: 'p', seq: 1, handle: 5, width: 2, height: 3 }), null);
  assert.equal(toRuntimeOf({ t: 'fragments', fragments: [{ component: 'a' }] }), null);
  assert.deepEqual(toRuntimeOf({ t: 'stop' }), { t: 'stop' });
  assert.equal(toRuntimeOf({ t: 'what' }), null);
  assert.equal(toRuntimeOf('stop'), null);
  const start = { appKey: 'k', appDir: 'a', dataDir: 'd', exe: 'e', args: '', dll: 'x', sim: null, fragments: [{ component: 'c', dir: 'd' }] };
  assert.deepEqual(toRuntimeOf({ t: 'start', start }), { t: 'start', start });
  assert.equal(toRuntimeOf({ t: 'start', start: { ...start, sim: 3 } }), null);
});
