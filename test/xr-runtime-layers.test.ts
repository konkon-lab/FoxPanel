import test from 'node:test';
import assert from 'node:assert/strict';
import type { XrLayer } from '@konkon-lab/foxpanel-sdk';
import { overlayKey, SETTLE_MS } from '../src/xr/layers.ts';
import { invert, mul, type Mat34 } from '../src/shared/xr-mat.ts';
import { EVENT_QUIT, ROLE_LEFT } from '../src/xr/native/structs.ts';
import { LINGER_MS, PROBE_MS } from '../src/xr/runtime.ts';
import type { FakeVr } from '../src/xr/fake.ts';
import { APP_KEY, rig, type Rig } from './xr-runtime-helpers.ts';

const HEAD: Mat34 = [1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 1, 0];
// 通道里是 32 位浮点数：位置、宽度都取二进制能精确表示的数
const SPOT: Mat34 = [1, 0, 0, 0.125, 0, 1, 0, 1.25, 0, 0, 1, -0.75];
const SHIFT: Mat34 = [0, 0, 1, 1, 0, 1, 0, 0.5, -1, 0, 0, -2];   // 原始空间到站立空间：转 90° 再平移

const near = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? NaN)) < 1e-5);

const panel = (patch: Partial<XrLayer> = {}): XrLayer => ({ key: 'main', source: { panel: 'x.panel' }, place: { space: 'standing', mat: SPOT }, meters: 0.5, shown: true, ...patch });

test('悬浮窗口的键：应用键:组件 id:组件给的键；超过 100 字节时截断(不切开一个字)，末尾接完整键的哈希前 8 位', () => {
  assert.equal(overlayKey('k', 'a.b', 'pointer.left'), 'k:a.b:pointer.left');
  const long = overlayKey('yanuo.app', 'a.b', '面'.repeat(60));
  assert.ok(Buffer.byteLength(long) <= 100);
  assert.match(long, /^yanuo\.app:a\.b:面+[0-9a-f]{8}$/);
  assert.notEqual(long, overlayKey('yanuo.app', 'a.b', `${'面'.repeat(59)}x`));
  const ascii = overlayKey('k', 'a.b', 'x'.repeat(200));
  assert.equal(ascii.length, 100);
});

test('期望状态到悬浮窗口：建(键、名字)、宽度、上下次序、显示范围、位置、显示；改了才告诉 SteamVR；去掉的拆掉', () => {
  const r = rig();
  r.backend.setup = vr => vr.setPose(0, HEAD);
  const a = r.acquire('a.one');
  a.desire({ layers: [panel({ name: 'Main', sort: 3, bounds: [0, 0, 0.5, 1] })] });
  r.frame();
  const vr = r.backend.vr;
  assert.ok(vr);
  const o = vr.find(`${APP_KEY}:a.one:main`);
  assert.ok(o);
  assert.equal(o.name, 'Main');
  assert.equal(o.meters, 0.5);
  assert.equal(o.sort, 3);
  assert.deepEqual(o.bounds, [0, 0, 0.5, 1]);
  assert.equal(o.premultiplied, true, '页面的帧是预乘透明度的');
  assert.equal(o.origin, 'standing');
  assert.deepEqual(o.pose, SPOT);
  assert.equal(o.visible, true);
  const calls = vr.calls.length;
  r.frame();
  assert.deepEqual(vr.calls.slice(calls).filter(c => !['events', 'roleIndex', 'poses', 'universeId', 'dashboard', 'activate', 'waitSync', 'rawToStanding'].includes(c.name)), [], '没变时不调');
  a.desire({ layers: [panel({ shown: false, meters: 0.75 })] });
  r.frame();
  assert.equal(o.visible, false);
  assert.equal(o.meters, 0.75);
  assert.deepEqual(o.bounds, [0, 0, 1, 1], '去掉显示范围时恢复整张');
  a.desire({ layers: [] });
  r.frame();
  assert.equal(o.destroyed, true);
});

test('原生背板按层启用，切换时复用悬浮窗口，重连时恢复各层设置', () => {
  const r = rig();
  const a = r.acquire('a.one');
  const canvas = panel({ key: 'note', source: { canvas: 'note.js' } });
  a.desire({ layers: [panel({ backside: true }), canvas] });
  r.frame();
  const vr = r.backend.vr;
  const main = vr?.find(`${APP_KEY}:a.one:main`);
  const note = vr?.find(`${APP_KEY}:a.one:note`);
  assert.ok(vr && main && note);
  assert.deepEqual([main.backside, note.backside], [true, false]);
  a.desire({ layers: [panel({ backside: false }), canvas] });
  r.frame();
  assert.equal(main.backside, false);
  a.desire({ layers: [panel({ backside: true }), canvas] });
  r.frame();
  r.frame();
  const flags = vr.args('setBackside');
  assert.deepEqual(flags, [[main.handle, true], [note.handle, false], [main.handle, false], [main.handle, true]]);
  vr.emit(EVENT_QUIT);
  r.frame();
  r.clock.t += PROBE_MS;
  r.runtime.idle();
  r.frame();
  assert.notEqual(r.backend.vr, vr);
  assert.deepEqual(r.backend.vr?.args('setBackside').slice(flags.length).map(c => c[1]), [true, false]);
});

test('设置原生背板失败时保留面板显示且不逐帧重复警告', t => {
  const r = rig();
  r.backend.setup = vr => { t.mock.method(vr, 'setBackside', () => 10); };
  const a = r.acquire('a.one');
  a.desire({ layers: [panel({ backside: true })] });
  r.frame();
  r.frame();
  assert.equal(a.frame()?.layers['main']?.shown, true);
  assert.deepEqual(r.logs('warn'), ['a.one: layer main backside failed: 10']);
});

test('期望状态到悬浮窗口：相对设备的交给 SteamVR 贴在设备上；设备不在时隐藏；没给位置的不显示', () => {
  const r = rig();
  r.backend.setup = vr => {
    vr.setPose(0, HEAD);
    vr.setRole(ROLE_LEFT, 5);
    vr.setPose(5, SPOT);
  };
  const a = r.acquire('a.one');
  const rel: Mat34 = [1, 0, 0, 0, 0, 1, 0, 0.125, 0, 0, 1, 0];
  a.desire({ layers: [panel({ place: { device: 'left', mat: rel } }), panel({ key: 'hat', place: { device: 'head', mat: rel } }), panel({ key: 'nowhere', place: null })] });
  r.frame();
  const vr = r.backend.vr;
  assert.ok(vr);
  const wrist = vr.find(`${APP_KEY}:a.one:main`);
  assert.deepEqual([wrist?.device, wrist?.pose, wrist?.visible], [5, rel, true]);
  assert.equal(vr.find(`${APP_KEY}:a.one:hat`)?.device, 0);
  assert.equal(vr.find(`${APP_KEY}:a.one:nowhere`)?.visible, false);
  vr.setRole(ROLE_LEFT, null);
  r.frame();
  assert.equal(wrist?.visible, false);
  assert.equal(a.frame()?.layers['main']?.shown, false);
});

test('上传的图像：像素直接交给 SteamVR(不预乘)，换了才再交；fullWidth 按图像宽度换算实际宽度', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.send({ kind: 'image', name: 'dot', width: 2, height: 1, pixels: new Uint8Array(8).fill(9) });
  a.desire({ layers: [{ key: 'dot', source: { image: 'dot' }, place: { space: 'standing', mat: SPOT }, meters: 0.25, fullWidth: 4, shown: true }] });
  r.frame();
  const vr = r.backend.vr;
  assert.ok(vr);
  const o = vr.find(`${APP_KEY}:a.one:dot`);
  assert.equal(o?.premultiplied, false);
  assert.deepEqual(o?.image?.rgba, new Uint8Array(8).fill(9));
  assert.equal(o?.meters, 0.125);
  assert.deepEqual(a.frame()?.layers['dot'], { width: 2, height: 1, span: 0.125, shown: true, repaint: 0 });
  r.frame();
  assert.equal(vr.args('setPixels').length, 1);
  a.send({ kind: 'image', name: 'dot', width: 2, height: 1, pixels: new Uint8Array(8).fill(1) });
  r.frame();
  assert.equal(vr.args('setPixels').length, 2);
});

test('页面的帧：期望状态引用的页面列进 wanted(变了才发)；只留最新一帧，复制完贴出去，同一帧隔 30 ms 再复制一次后还给主线程', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.desire({ layers: [panel(), panel({ key: 'mirror', bounds: [0.5, 0, 1, 1] }), { ...panel({ key: 'note' }), source: { canvas: 'note.js' } }] });
  r.frame();
  const wanted = r.posts.filter(p => p.t === 'wanted');
  assert.deepEqual(wanted, [{ t: 'wanted', pages: [{ component: 'a.one', id: 'a.one/note.js' }, { component: 'a.one', id: 'x.panel' }] }]);
  const released = (): number[] => r.posts.flatMap(p => (p.t === 'release' && p.id === 'x.panel' ? [p.seq] : []));
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 1, handle: '501', width: 800, height: 400, repaint: 0 });
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 2, handle: '502', width: 800, height: 400, repaint: 0 });
  assert.deepEqual(released(), [1], '只留最新的');
  r.runtime.receive({ t: 'frame', id: 'other.panel', seq: 7, handle: '9', width: 1, height: 1, repaint: 0 });
  assert.ok(r.posts.some(p => p.t === 'release' && p.id === 'other.panel' && p.seq === 7), '不要的页面的帧马上还');
  const gpu = r.backend.gpuNow;
  const vr = r.backend.vr;
  assert.ok(gpu && vr);
  r.frame(1);
  assert.deepEqual(gpu.args('beginCopy').map(c => c[0]), [502n]);
  assert.equal(vr.args('setTexture').length, 0, '复制完之前不贴');
  assert.deepEqual(a.frame()?.layers['main'], { width: 0, height: 0, span: 0.5, shown: true, repaint: 0 }, '复制完之前不报纹理的大小');
  r.frame(1);
  const textures = vr.args('setTexture');
  assert.equal(textures.length, 2, '同一张纹理贴给引用它的两个悬浮窗口');
  assert.equal(textures[0]?.[1], textures[1]?.[1]);
  assert.deepEqual(a.frame()?.layers['main'], { width: 800, height: 400, span: 0.5, shown: true, repaint: 0 });
  r.frame(SETTLE_MS);
  assert.deepEqual(gpu.args('beginCopy').map(c => c[0]), [502n, 502n], '隔 30 ms 再复制一次');
  r.frame(1);
  r.frame(1);
  assert.deepEqual(released(), [1, 2]);
  // 名单没变不再发
  a.desire({ layers: [panel(), panel({ key: 'mirror' }), { ...panel({ key: 'note' }), source: { canvas: 'note.js' } }] });
  r.frame();
  assert.equal(r.posts.filter(p => p.t === 'wanted').length, 1);
  // 都隐藏、不待命：帧来了就还
  a.desire({ layers: [panel({ shown: false })] });
  r.frame();
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 3, handle: '503', width: 800, height: 400, repaint: 0 });
  assert.deepEqual(released(), [1, 2, 3]);
  // 待命的照常复制，画面变了贴出去
  a.desire({ layers: [panel({ shown: false, standby: true })] });
  r.frame();
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 4, handle: '504', width: 800, height: 400, repaint: 0 });
  r.frame(1);
  r.frame(1);
  assert.equal(gpu.args('beginCopy').at(-1)?.[0], 504n);
  // 页面没了：手里的帧都还掉；之后同一个 id 来的帧当成新的一页(序号从头来)
  r.runtime.receive({ t: 'gone', id: 'x.panel' });
  assert.deepEqual(released(), [1, 2, 3, 4]);
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 1, handle: '601', width: 800, height: 400, repaint: 0 });
  r.frame(1);
  assert.equal(gpu.args('beginCopy').at(-1)?.[0], 601n);
  a.desire({ layers: [] });
  r.frame();
  assert.deepEqual(released(), [1, 2, 3, 4, 1]);
  assert.deepEqual(r.posts.filter(p => p.t === 'wanted').at(-1), { t: 'wanted', pages: [] });
});

test('页面的帧：页面没了时正在复制的那一帧复制完再还，等着的那一帧马上还', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.desire({ layers: [panel()] });
  r.frame();
  const gpu = r.backend.gpuNow;
  assert.ok(gpu);
  const released = (): number[] => r.posts.flatMap(p => (p.t === 'release' && p.id === 'x.panel' ? [p.seq] : []));
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 1, handle: '501', width: 800, height: 400, repaint: 0 });
  gpu.busy = true;
  r.frame(1);
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 2, handle: '502', width: 800, height: 400, repaint: 0 });
  r.runtime.receive({ t: 'gone', id: 'x.panel' });
  assert.deepEqual(released(), [2]);
  r.frame(1);
  assert.deepEqual(released(), [2]);
  gpu.busy = false;
  r.frame(1);
  assert.deepEqual(released(), [2, 1]);
});

test('重画请求：带有编号的一帧复制满两次后才报出；页面连续出帧时将它复制满两次后换最新的一帧；页面销毁、断开后为 0', () => {
  const r = rig();
  const a = r.acquire('a.one');
  const layers = [{ ...panel({ shown: false, standby: true }), source: { canvas: 'sheet.js' } }];
  a.desire({ layers });
  r.frame();
  const id = 'a.one/sheet.js';
  let seq = 0;
  const paint = (repaint: number): void => r.runtime.receive({ t: 'frame', id, seq: ++seq, handle: String(500 + seq), width: 800, height: 400, repaint });
  const copied = (): unknown[] => r.backend.gpuNow?.args('beginCopy').map(c => c[0]) ?? [];
  const reported = (): number | undefined => a.frame()?.layers['main']?.repaint;
  // 没有请求的帧
  paint(0);
  for (const ms of [1, 1, SETTLE_MS, 1]) r.frame(ms);
  assert.deepEqual([copied(), reported()], [[501n, 501n], 0]);
  // 第一次复制完成时尚不报，第二次复制完成时报出
  paint(1);
  r.frame(1);
  r.frame(1);
  assert.deepEqual([copied().slice(2), reported(), a.frame()?.layers['main']?.width], [[502n], 0, 800]);
  r.frame(SETTLE_MS);
  assert.equal(reported(), 0);
  r.frame(1);
  assert.deepEqual([copied().slice(2), reported()], [[502n, 502n], 1]);
  // 每 10 毫秒收到一帧：请求的第一帧复制满两次后换最新的一帧，此后按最新的复制
  for (let ms = 0; ms < 100 && reported() !== 2; ms += 10) {
    paint(2);
    r.frame(10);
  }
  assert.deepEqual([reported(), copied().slice(4, 6)], [2, [503n, 503n]]);
  const before = copied().length;
  paint(2);
  r.frame(10);
  paint(2);
  r.frame(10);
  assert.ok(copied().length > before, '已报出的请求不影响换帧');
  // 页面销毁：请求作废，正在复制的一帧复制完也不报出
  paint(3);
  r.frame(1);
  assert.equal(copied().at(-1), BigInt(500 + seq));
  r.runtime.receive({ t: 'gone', id });
  for (const ms of [1, SETTLE_MS, 1]) {
    r.frame(ms);
    assert.equal(reported(), 0);
  }
  // 断开后重新连接
  paint(4);
  for (const ms of [1, 1, SETTLE_MS, 1]) r.frame(ms);
  assert.equal(reported(), 4);
  r.backend.vr?.emit(EVENT_QUIT);
  r.frame();
  r.clock.t += PROBE_MS;
  r.runtime.idle();
  r.frame();
  assert.deepEqual([r.runtime.live, reported()], [true, 0]);
});

test('页面的帧：纹理变大时重建；fullWidth 按纹理宽度换算实际宽度', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.desire({ layers: [panel({ fullWidth: 800 })] });
  r.frame();
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 1, handle: '1', width: 1200, height: 400, repaint: 0 });
  r.frame(1);
  r.frame(1);
  const gpu = r.backend.gpuNow;
  assert.ok(gpu);
  assert.deepEqual(gpu.args('createTexture'), [[1200, 400]]);
  assert.equal(r.backend.vr?.find(`${APP_KEY}:a.one:main`)?.meters, 0.75);
  r.runtime.receive({ t: 'frame', id: 'x.panel', seq: 2, handle: '2', width: 400, height: 400, repaint: 0 });
  r.frame(1);
  assert.deepEqual(gpu.args('createTexture'), [[1200, 400], [400, 400]]);
  assert.equal(gpu.objects.filter(o => o.kind === 'texture' && o.released).length, 1);
  assert.equal(a.frame()?.layers['main']?.width, 1200, '新的一帧复制完之前报上一帧的大小');
  r.frame(1);
  assert.deepEqual(a.frame()?.layers['main'], { width: 400, height: 400, span: 0.25, shown: true, repaint: 0 });
});

test('键被占用(上一个运行时线程没收尾)：按键找回来接着用，宽度、上下次序、显示范围、旗标都重设一遍', () => {
  const r = rig();
  const left: { overlay: ReturnType<FakeVr['leave']> | null } = { overlay: null };
  r.backend.setup = vr => {
    left.overlay = Object.assign(vr.leave(`${APP_KEY}:a.one:main`), { sort: 7, meters: 3, bounds: [0, 0, 0.5, 0.5], premultiplied: false });
  };
  const a = r.acquire('a.one');
  a.desire({ layers: [panel({ shown: false })] });
  r.frame();
  const vr = r.backend.vr;
  assert.ok(vr && left.overlay);
  const found = vr.find(`${APP_KEY}:a.one:main`);
  assert.equal(found, left.overlay);
  assert.equal(found?.visible, false, '找回来先隐藏');
  assert.equal(found?.backside, false, '未指定背板时清除旧悬浮窗口的背板');
  assert.deepEqual([found?.sort, found?.meters, found?.bounds, found?.premultiplied], [0, 0.5, [0, 0, 1, 1], true]);
  assert.equal(r.logs('warn').length, 0);
});

test('建不出来的悬浮窗口记一行，期望状态变了再试', () => {
  const r = rig();
  const a = r.acquire('a.one');
  a.desire({ layers: [panel()] });
  const vr = r.backend.vr;
  assert.ok(vr);
  vr.fail('overlay', 'no room');
  r.frame();
  r.frame();
  assert.equal(vr.args('overlay').length, 1);
  assert.deepEqual(r.logs('warn'), ['a.one: layer main: no room']);
  vr.fail('overlay', null);
  a.desire({ layers: [panel({ meters: 0.625 })] });
  r.frame();
  assert.equal(vr.find(`${APP_KEY}:a.one:main`)?.meters, 0.625);
});

test('SteamVR 没有执行显示、隐藏时，快照里报实际的情况，之后每帧再试', () => {
  const r = rig();
  const key = `${APP_KEY}:a.one:main`;
  r.backend.setup = vr => { vr.stuck.add(key); };
  const a = r.acquire('a.one');
  const vr = r.backend.vr;
  assert.ok(vr);
  const shown = (): unknown[] => {
    r.frame();
    return [vr.find(key)?.visible, a.frame()?.layers['main']?.shown];
  };
  a.desire({ layers: [panel()] });
  assert.deepEqual(shown(), [false, false]);
  vr.stuck.clear();
  assert.deepEqual(shown(), [true, true]);
  vr.stuck.add(key);
  a.desire({ layers: [panel({ shown: false })] });
  assert.deepEqual(shown(), [true, true]);
  vr.stuck.clear();
  assert.deepEqual(shown(), [false, false]);
});

test('锚定空间：头显姿态有效那一帧定基准(取 SteamVR 给的变换)，放在锚定空间的悬浮窗口按原始空间交给 SteamVR；基准变了重新放', () => {
  const r = rig();
  r.backend.setup = vr => {
    vr.base = SHIFT;
    vr.universe = 5n;
  };
  const a = r.acquire('a.one', { spaces: ['anchored', 'standing'] });
  a.desire({ layers: [panel({ place: { space: 'anchored', mat: SPOT } })] });
  r.frame();
  const vr = r.backend.vr;
  assert.ok(vr);
  const o = vr.find(`${APP_KEY}:a.one:main`);
  assert.equal(o?.origin, 'standing', '还没定基准时锚定空间就是站立空间');
  vr.setPose(0, HEAD);
  r.frame();
  assert.equal(o?.origin, 'raw');
  assert.ok(o && near(o.pose, mul(invert(SHIFT), SPOT)));
  assert.ok(o && near(vr.where(o) ?? [], SPOT), '这一刻锚定空间和站立空间重合');
  const f = a.frame();
  assert.ok(f && near(f.poses.anchored?.head.mat ?? [], HEAD));
  // 别的程序挪动游玩空间：站立空间里的头动了，锚定空间里的不动
  const moved: Mat34 = [1, 0, 0, 0.5, 0, 1, 0, 0, 0, 0, 1, 0];
  vr.base = mul(moved, SHIFT);
  vr.setPose(0, mul(moved, HEAD));
  r.frame();
  const g = a.frame();
  assert.ok(g && near(g.poses.anchored?.head.mat ?? [], HEAD));
  assert.ok(g && near(g.poses.standing?.head.mat ?? [], mul(moved, HEAD)));
  // 追踪空间换了：重新定基准、重新放
  const places = vr.args('place').length;
  vr.universe = 6n;
  r.frame();
  assert.equal(vr.args('place').length, places + 1);
  assert.ok(o && near(vr.where(o) ?? [], SPOT));
});

test('锚定空间的基准归运行时：追踪空间没变时断开再连沿用；收到 SteamVR 退出的事件、探测到它没在运行时清除；别的运行时不沿用', () => {
  const start = (): Rig => {
    const r = rig();
    r.backend.setup = vr => {
      vr.base = SHIFT;
      vr.universe = 5n;
      vr.setPose(0, HEAD);
    };
    return r;
  };
  // 连接并运行一帧，随后释放取用并断开；返回这次连接的基准的来源
  const from = (r: Rig): string => {
    r.clock.t += PROBE_MS;
    r.acquire('a.one');
    r.frame();
    const line = r.logs('info').findLast(t => t.startsWith('anchored space from'));
    r.release('a.one');
    r.frame(LINGER_MS);
    assert.equal(r.runtime.live, false);
    return /from (.+), universe/.exec(line ?? '')?.[1] ?? '';
  };
  const r = start();
  assert.deepEqual([from(r), from(r)], ['chaperone', 'last connection']);
  assert.equal(from(start()), 'chaperone', '别的运行时从头定');
  // 连着时 SteamVR 退出
  r.clock.t += PROBE_MS;
  r.acquire('a.one');
  r.backend.vr?.emit(EVENT_QUIT);
  r.frame();
  assert.equal(r.runtime.live, false);
  assert.deepEqual([from(r), from(r)], ['chaperone', 'last connection']);
  // 没连着时探测到 SteamVR 没在运行
  r.backend.up = false;
  r.clock.t += PROBE_MS;
  r.acquire('a.one');
  assert.equal(r.runtime.live, false);
  r.backend.up = true;
  assert.equal(from(r), 'chaperone');
});
