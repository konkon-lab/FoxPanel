import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Block, Sheet } from '../components/screen-translate/src/blocks.ts';
import { FakeLost, FakeSnapGpu, FakeSnapVr, testImage } from '../components/screen-translate/src/fake.ts';
import { cornerPoses, cropBox, frameRect, MARK_METERS, pairBox, type EyeView, type Rect } from '../components/screen-translate/src/frame.ts';
import { Grab, GRAB_RETRY_MS, GRAB_TRIES, PAIR_TRIES, READ_MS, type GrabStep } from '../components/screen-translate/src/grab.ts';
import { ACK_MS, FRAME_MS, Layer, LINGER_MS, RESULT_SORT, SHEET_FPS, SIZE_SLACK } from '../components/screen-translate/src/layer.ts';
import { BUSY_COLOR, cornerBitmap, MARK_SORT, markBitmap } from '../components/screen-translate/src/marks.ts';
import type { ActiveSet } from '../components/_shared/openvr/api.ts';
import { PROBE_MS } from '../components/_shared/openvr/probe.ts';
import { ACTION_FRAME, ACTION_SET, ACTION_SHOOT, ACTION_SQUEEZE, ACTION_STICK, MOVE_SET, STICK_MIN } from '../components/screen-translate/src/session.ts';
import { readSettings } from '../components/screen-translate/src/settings.ts';
import { IDENTITY, type Mat34 } from '../components/_shared/openvr/mat.ts';
import { EVENT_QUIT, EYE_LEFT, EYE_RIGHT } from '../components/_shared/openvr/structs.ts';
import { APP, at, BLOCK, connected, defaultRect, DEVICE, FakeFeed, HEAD, LEFT, near, PROBE, RIGHT, ROLE, SnapRig, SOURCE } from './screen-translate-helpers.ts';

const VR_DIR = path.resolve(import.meta.dirname, '..', 'components', 'screen-translate', 'vr');
const json = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(VR_DIR, name), 'utf8'));

// ---------- 探测和连接 ----------

test('SteamVR 未运行时不建立连接，每 5 秒探测一次；运行后建立连接', t => {
  const rig = new SnapRig(t);
  rig.backend.up = false;
  rig.session.start();
  assert.deepEqual([PROBE_MS, PROBE, rig.backend.probes, rig.session.connected], [5000, 5000, 1, false]);
  rig.wait(PROBE - 1);
  assert.equal(rig.backend.probes, 1);
  rig.wait(1);
  rig.wait(PROBE);
  assert.deepEqual([rig.backend.probes, rig.backend.options.length, rig.logs, rig.changed], [3, 0, [], 0]);
  rig.backend.up = true;
  rig.wait(PROBE);
  assert.deepEqual([rig.session.connected, rig.backend.options.length, rig.logs, rig.changed], [true, 1, ['steamvr connected'], 1]);
  // 已连接时不再探测
  rig.wait(PROBE * 2);
  assert.equal(rig.backend.probes, 4);
  rig.session.stop();
});

test('连接：给出应用清单、应用键、动作清单；取句柄、建四个角标的次序和参数；连接建立后提供本次连接', t => {
  const rig = connected(t);
  const [options] = rig.backend.options;
  assert.deepEqual([options?.appManifest, options?.appKey, options?.actionManifest], ['vr/manifest.vrmanifest', APP, 'vr/actions.json']);
  assert.deepEqual(rig.backend.calls.map(c => c.name), [
    'handle', 'handle', 'handle', 'handle', 'handle', 'handle', 'handle', 'handle',
    'overlay', 'setWidth', 'setSortOrder', 'overlay', 'setWidth', 'setSortOrder', 'overlay', 'setWidth', 'setSortOrder', 'overlay', 'setWidth', 'setSortOrder',
    'refreshRate',
  ]);
  assert.deepEqual(rig.vr.args('handle'), [
    ['set', ACTION_SET], ['action', ACTION_FRAME], ['action', ACTION_SQUEEZE], ['action', ACTION_SHOOT], ['set', MOVE_SET], ['action', ACTION_STICK],
    ['source', SOURCE.left], ['source', SOURCE.right],
  ]);
  assert.deepEqual(rig.vr.args('overlay').map(a => a[0]), [0, 1, 2, 3].map(i => `${APP}:corner.${i}`));
  for (const o of rig.corners()) assert.deepEqual([o.meters, o.sort, o.visible, o.image], [MARK_METERS, MARK_SORT, false, null]);
  assert.deepEqual([rig.trail, rig.attached.length, rig.attached[0]?.vr === rig.vr, rig.attached[0]?.gpu === rig.gpu], [['attach'], 1, true, true]);
  assert.deepEqual([rig.logs, rig.changed], [['steamvr connected'], 1]);
  rig.session.stop();
});

test('连接出错：同一错误仅记录一次，错误变化时再次记录；之后正常建立连接', t => {
  const rig = new SnapRig(t);
  rig.backend.connectError = 'SteamVR 初始化失败 108';
  rig.session.start();
  rig.wait(PROBE);
  rig.wait(PROBE);
  assert.deepEqual([rig.logs, rig.backend.options.length, rig.session.connected], [['error: vr: SteamVR 初始化失败 108'], 3, false]);
  rig.backend.connectError = '无法获取 IVROverlay_028(105)';
  rig.wait(PROBE);
  rig.backend.connectError = null;
  rig.wait(PROBE);
  assert.deepEqual(rig.logs, ['error: vr: SteamVR 初始化失败 108', 'error: vr: 无法获取 IVROverlay_028(105)', 'steamvr connected']);
  assert.deepEqual([rig.changed, rig.trail], [1, ['attach']]);
  rig.session.stop();
});

test('连接过程中出错(无法获取句柄)：释放本次连接，不对外提供', t => {
  const rig = new SnapRig(t);
  rig.backend.prepare = vr => { vr.fail('handle', '获取 /actions/capture 句柄失败 1'); };
  rig.session.start();
  const [link] = rig.backend.links;
  assert.deepEqual([rig.session.connected, rig.logs, rig.trail, rig.changed], [false, ['error: vr: 获取 /actions/capture 句柄失败 1'], [], 0]);
  assert.deepEqual([link?.vr.closed, link?.gpu.disposed], [true, true]);
  // 动作集的句柄没取到：不更新动作集
  assert.deepEqual(link?.vr.args('activate'), []);
  rig.session.stop();
});

// ---------- 每帧 ----------

test('每帧：取事件、姿态、两只手的设备，更新动作集，读两只手的扳机、握把的力度和握把键；每帧通知一次', t => {
  const rig = connected(t);
  const before = rig.backend.calls.length;
  rig.step();
  assert.deepEqual(rig.backend.calls.slice(before).map(c => c.name), [
    'events', 'poses', 'roleIndex', 'roleIndex', 'activate', 'button', 'button', 'axis', 'button', 'axis', 'button', 'vector', 'vector',
  ]);
  const id = (kind: 'set' | 'action' | 'source', name: string): unknown => rig.vr.args('handle').findIndex(a => a[0] === kind && a[1] === name) + 1;
  assert.deepEqual(rig.vr.args('button'), [
    [id('action', ACTION_SHOOT), id('source', SOURCE.left)], [id('action', ACTION_SHOOT), id('source', SOURCE.right)],
    [id('action', ACTION_FRAME), id('source', SOURCE.left)], [id('action', ACTION_FRAME), id('source', SOURCE.right)],
  ]);
  assert.deepEqual(rig.vr.args('axis'), [[id('action', ACTION_SQUEEZE), id('source', SOURCE.left)], [id('action', ACTION_SQUEEZE), id('source', SOURCE.right)]]);
  assert.deepEqual(rig.vr.args('vector'), [[id('action', ACTION_STICK), id('source', SOURCE.left)], [id('action', ACTION_STICK), id('source', SOURCE.right)]]);
  assert.deepEqual(rig.vr.args('activate'), [[{ set: id('set', ACTION_SET), priority: 0 }, { set: id('set', MOVE_SET), priority: 0 }]]);
  rig.step(4);
  assert.deepEqual([rig.ticks, rig.events], [5, []]);
  rig.session.stop();
});

test('握把的力度：双手均达到设定力度后开始计时，未达到时按下握把键也不计入；松开持续 120 毫秒后取消', t => {
  const rig = connected(t);
  rig.framing = { ...rig.framing, gripForce: 0.75 };
  rig.grip('left', true);
  rig.grip('right', true);
  rig.squeeze('left', 1);
  rig.squeeze('right', 0.7);
  rig.step(40);
  assert.equal(rig.events.length, 0);
  // 力度达到即视为按住，不考虑握把键
  rig.grip('left', false);
  rig.grip('right', false);
  rig.squeeze('right', 0.75);
  rig.step(25);
  assert.equal(rig.events.length, 0);
  rig.step();
  assert.deepEqual(rig.events.map(e => e.kind), ['show']);
  // 按住后力度略有下降仍视为按住
  rig.squeeze('left', 0.7);
  rig.step();
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'move']);
  rig.squeeze('left', 0.6);
  rig.step(11);
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'move']);
  rig.step();
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'move', 'hide']);
  rig.session.stop();
});

test('握把的力度：截图后力度降至设定值以下但未完全松开时继续屏蔽按键，扳机不计为非取景时的按下；完全松开后解除屏蔽', t => {
  const rig = connected(t);
  const priority = (): number => rig.vr.priority;
  for (const side of ['left', 'right'] as const) rig.squeeze(side, 0.8);
  rig.step(26);
  rig.trigger('right', true);
  rig.step();
  assert.equal(rig.events.at(-1)?.kind, 'capture');
  rig.trigger('right', false);
  for (const side of ['left', 'right'] as const) rig.squeeze(side, 0.3);
  rig.step(3);
  assert.equal(priority(), BLOCK);
  rig.trigger('left', true);
  rig.step();
  rig.trigger('left', false);
  rig.step();
  assert.deepEqual([rig.pulls, priority()], [0, BLOCK]);
  for (const side of ['left', 'right'] as const) rig.squeeze(side, 0.004);
  rig.step(2);
  assert.equal(priority(), 0);
  rig.trigger('left', true);
  rig.step();
  assert.equal(rig.pulls, 1);
  rig.session.stop();
});

test('取景键绑定到其他按键、力度仍绑定在握把上：按下取景键即视为按住，不考虑力度；未按取景键时仍按力度判断', t => {
  const rig = connected(t);
  const A_BUTTON = 901;
  for (const side of ['left', 'right'] as const) {
    rig.bindFrame(side, A_BUTTON);
    rig.squeeze(side, 0);
    rig.grip(side, true);
  }
  rig.step(26);
  assert.deepEqual(rig.events.map(e => e.kind), ['show']);
  // 松开取景键就取消
  for (const side of ['left', 'right'] as const) rig.grip(side, false);
  rig.step(12);
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'hide']);
  rig.step(2);
  for (const side of ['left', 'right'] as const) rig.squeeze(side, 0.6);
  rig.step(26);
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'hide', 'show']);
  rig.session.stop();
});

test('无法确定取景键来自哪个按键时，提供力度的手柄仅按力度判断', t => {
  const rig = connected(t);
  for (const side of ['left', 'right'] as const) {
    rig.bindFrame(side, null);
    rig.squeeze(side, 0.3);
    rig.grip(side, true);
  }
  rig.step(40);
  assert.equal(rig.events.length, 0);
  rig.session.stop();
});

test('握把的力度：一侧手柄提供力度、另一侧不提供时分别判断；不提供力度时设定的力度不起作用', t => {
  const rig = connected(t);
  rig.framing = { ...rig.framing, gripForce: 1 };
  rig.grip('left', true);
  rig.grip('right', true);
  rig.squeeze('right', 0.9);
  rig.step(40);
  assert.equal(rig.events.length, 0);
  rig.squeeze('right', null);
  rig.step(26);
  assert.deepEqual(rig.events.map(e => e.kind), ['show']);
  rig.session.stop();
});

test('显示取景框所需的按住时长遵循设置', t => {
  const rig = connected(t);
  rig.framing = { ...rig.framing, holdMs: 600 };
  rig.grip('left', true);
  rig.grip('right', true);
  rig.step(60);
  assert.equal(rig.events.length, 0);
  rig.step();
  assert.deepEqual(rig.events.map(e => e.kind), ['show']);
  rig.session.stop();
});

test('屏蔽按键：启用时，取景框显示期间及按键未完全松开的帧使用最高优先级，其他帧为 0', t => {
  const rig = connected(t);
  const priority = (): number => rig.vr.priority;
  rig.grip('left', true);
  rig.grip('right', true);
  // 握把生效的帧开始计时，250 毫秒后显示取景框；显示取景框的帧仍依据上一帧的状态确定优先级
  rig.step(26);
  assert.deepEqual([rig.events.map(e => e.kind), priority()], [['show'], 0]);
  rig.step();
  assert.deepEqual([rig.events.at(-1)?.kind, priority()], ['move', BLOCK]);
  // 截图后握把仍按住：继续屏蔽
  rig.trigger('right', true);
  rig.step();
  assert.deepEqual([rig.events.at(-1)?.kind, priority()], ['capture', BLOCK]);
  rig.step(3);
  assert.equal(priority(), BLOCK);
  rig.grip('left', false);
  rig.grip('right', false);
  rig.trigger('right', false);
  rig.step();
  assert.equal(priority(), BLOCK);
  rig.step();
  assert.equal(priority(), 0);
  assert.deepEqual(rig.events.map(e => e.kind).filter(k => k !== 'move'), ['show', 'capture']);
  rig.session.stop();
});

test('非取景时按下扳机：由松开变为按下的帧通知一次，不屏蔽游戏按键；双手握把按住等待取景框、取景中截图、按键未完全松开期间的按下不通知', t => {
  const rig = connected(t);
  rig.trigger('left', true);
  rig.step(5);
  assert.equal(rig.pulls, 1);
  rig.trigger('left', false);
  rig.step();
  rig.trigger('right', true);
  rig.step();
  assert.deepEqual([rig.pulls, rig.events, [...new Set(rig.vr.args('activate').map(([a]) => (a as ActiveSet).priority))]], [2, [], [0]]);
  rig.trigger('right', false);
  rig.step();
  // 握把按着、还没出框
  rig.grip('left', true);
  rig.grip('right', true);
  rig.step(10);
  rig.trigger('left', true);
  rig.step();
  assert.deepEqual([rig.pulls, rig.events], [2, []]);
  rig.trigger('left', false);
  rig.grip('left', false);
  rig.step();
  // 取景中截图，之后握把还按着再按一次
  rig.frame();
  rig.trigger('left', true);
  rig.step();
  rig.trigger('left', false);
  rig.step();
  rig.trigger('right', true);
  rig.step();
  assert.deepEqual([rig.pulls, rig.events.map(e => e.kind)], [2, ['show', 'capture']]);
  // 全部松开之后照常通知
  for (const side of ['left', 'right'] as const) {
    rig.grip(side, false);
    rig.trigger(side, false);
  }
  rig.step(2);
  rig.trigger('left', true);
  rig.step();
  assert.equal(rig.pulls, 3);
  rig.session.stop();
});

test('摇杆：任一摇杆推离中心达到界限期间每帧通知一次，取景框显示期间同样；未达到时不通知', t => {
  const rig = connected(t);
  rig.vr.tilt(ACTION_STICK, SOURCE.left, { x: 0.2, y: -0.2 });
  rig.step(2);
  assert.equal(rig.moves, 0);
  rig.vr.tilt(ACTION_STICK, SOURCE.left, { x: 0, y: -STICK_MIN });
  rig.step(2);
  assert.equal(rig.moves, 2);
  rig.vr.tilt(ACTION_STICK, SOURCE.left, { x: 0, y: 0 });
  rig.vr.tilt(ACTION_STICK, SOURCE.right, { x: 1, y: 0 });
  rig.frame();
  const { moves } = rig;
  rig.step();
  assert.deepEqual([rig.moves, rig.vr.priority], [moves + 1, BLOCK]);
  rig.session.stop();
});

test('屏蔽按键：关闭时优先级始终为 0，手势正常识别', t => {
  const rig = connected(t);
  rig.blockInput = false;
  rig.frame();
  rig.step(3);
  rig.trigger('left', true);
  rig.step(2);
  assert.deepEqual([...new Set(rig.vr.args('activate').map(([a]) => (a as ActiveSet).priority))], [0]);
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'move', 'move', 'move', 'capture']);
  rig.session.stop();
});

test('取景矩形不成立(一只手没有姿态、手不在面前)时握把按多久都不出框', t => {
  const rig = connected(t);
  rig.vr.setPose(DEVICE.left, null);
  rig.grip('left', true);
  rig.grip('right', true);
  rig.step(40);
  rig.vr.setPose(DEVICE.left, at(-0.15, 1.5, 0.4));
  rig.vr.setPose(DEVICE.right, at(0.15, 1.7, 0.4));
  rig.step(40);
  rig.vr.setRole(ROLE.left, null);
  rig.vr.setPose(DEVICE.left, LEFT);
  rig.vr.setPose(DEVICE.right, RIGHT);
  rig.step(40);
  assert.equal(rig.events.length, 0);
  rig.vr.setRole(ROLE.left, DEVICE.left);
  rig.step(26);
  assert.deepEqual(rig.events.map(e => e.kind), ['show']);
  rig.session.stop();
});

test('耗时过长的一帧在手势计时中最多计 50 毫秒：单帧 300 毫秒不会直接显示取景框', t => {
  const rig = connected(t);
  rig.grip('left', true);
  rig.grip('right', true);
  rig.step();
  rig.wait(300);
  assert.equal(rig.events.length, 0);
  // 已经算了 50 毫秒，再按 200 毫秒出框
  rig.step(19);
  assert.equal(rig.events.length, 0);
  rig.step();
  assert.deepEqual(rig.events.map(e => e.kind), ['show']);
  rig.session.stop();
});

test('卡住的一帧在手势计时里最多算 50 毫秒：取景中一帧 130 毫秒、这一帧取景矩形不成立不取消', t => {
  const rig = connected(t);
  rig.frame();
  rig.vr.setPose(DEVICE.left, null);
  rig.wait(130);
  assert.deepEqual(rig.events.map(e => e.kind), ['show']);
  rig.vr.setPose(DEVICE.left, LEFT);
  rig.step();
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'move']);
  // 一直不成立：照常计满 120 毫秒取消
  rig.vr.setPose(DEVICE.left, null);
  rig.step(11);
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'move']);
  rig.step();
  assert.deepEqual(rig.events.map(e => e.kind), ['show', 'move', 'hide']);
  rig.session.stop();
});

// ---------- 角标 ----------

test('角标位图：上边和左边各一条线的折角，其余像素全透明', () => {
  const { width, height, rgba } = cornerBitmap(4, 1, [1, 2, 3, 4]);
  assert.deepEqual([width, height], [4, 4]);
  const on = [1, 2, 3, 4];
  const off = [0, 0, 0, 0];
  assert.deepEqual([...rgba], [
    ...on, ...on, ...on, ...on,
    ...on, ...off, ...off, ...off,
    ...on, ...off, ...off, ...off,
    ...on, ...off, ...off, ...off,
  ]);
  const real = markBitmap([255, 255, 255], 1);
  assert.deepEqual([real.width, real.height, real.rgba.length], [64, 64, 64 * 64 * 4]);
  const pixel = (x: number, y: number): number[] => [...real.rgba.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
  assert.deepEqual([pixel(63, 7), pixel(7, 63), pixel(8, 8), pixel(63, 63)], [[255, 255, 255, 255], [255, 255, 255, 255], off, off]);
});

test('角标：显示取景框时设置白色位图、放置于四角并显示；移动时仅更新位置，不重新设置位图；截图和取消时隐藏', t => {
  const rig = connected(t);
  rig.frame();
  const white = markBitmap([255, 255, 255], 1);
  const poses = cornerPoses(defaultRect());
  rig.corners().forEach((o, i) => {
    assert.deepEqual([o.visible, o.image], [true, white]);
    near(o.pose, poses[i] ?? []);
  });
  assert.deepEqual([rig.vr.args('setPixels').length, rig.vr.args('show').length, rig.vr.args('place').length], [4, 4, 4]);
  // 右手往右挪 0.1 米
  rig.vr.setPose(DEVICE.right, at(0.25, 1.7, -0.4));
  rig.step();
  const moved = frameRect(HEAD, LEFT, at(0.25, 1.7, -0.4));
  assert.ok(moved);
  rig.corners().forEach((o, i) => near(o.pose, cornerPoses(moved)[i] ?? []));
  assert.deepEqual([rig.vr.args('setPixels').length, rig.vr.args('show').length, rig.vr.args('place').length], [4, 4, 8]);
  assert.deepEqual(rig.events.at(-1), { kind: 'move', rect: moved });
  rig.trigger('left', true);
  rig.step();
  assert.deepEqual([rig.events.at(-1), rig.corners().map(o => o.visible)], [{ kind: 'capture', rect: moved }, [false, false, false, false]]);
  rig.session.stop();
});

test('角标：取景时用设置的颜色，取景和识别期间都用设置的不透明度', t => {
  const { rgba } = markBitmap([18, 52, 86], 0.4);
  assert.deepEqual([[...rgba.subarray(0, 4)], [...rgba.subarray(-4)]], [[18, 52, 86, 102], [0, 0, 0, 0]]);
  const rig = new SnapRig(t);
  rig.framing = { ...rig.framing, markColor: [18, 52, 86], markOpacity: 0.4 };
  rig.session.start();
  rig.frame();
  for (const o of rig.corners()) assert.deepEqual(o.image, markBitmap([18, 52, 86], 0.4));
  rig.session.marks.busy(defaultRect());
  for (const o of rig.corners()) assert.deepEqual(o.image, markBitmap(BUSY_COLOR, 0.4));
  rig.session.stop();
});

test('角标：取消时收起；再出框时位图已经是白色的不重贴', t => {
  const rig = connected(t);
  rig.frame();
  rig.grip('left', false);
  rig.step(12);
  assert.deepEqual([rig.events.at(-1), rig.corners().map(o => o.visible), rig.vr.args('hide').length], [{ kind: 'hide' }, [false, false, false, false], 4]);
  rig.grip('right', false);
  rig.step();
  rig.frame();
  assert.deepEqual([rig.corners().map(o => o.visible), rig.vr.args('setPixels').length], [[true, true, true, true], 4]);
  rig.session.stop();
});

test('角标：识别和翻译期间改为强调色显示在截图矩形上，随后隐藏；未连接时不执行任何操作', t => {
  const rig = connected(t);
  const rect = defaultRect();
  rig.session.marks.busy(rect);
  const accent = markBitmap(BUSY_COLOR, 1);
  rig.corners().forEach((o, i) => {
    assert.deepEqual([o.visible, o.image], [true, accent]);
    near(o.pose, cornerPoses(rect)[i] ?? []);
  });
  rig.session.marks.busy(rect);
  assert.deepEqual([rig.vr.args('setPixels').length, rig.vr.args('show').length], [4, 4]);
  rig.session.marks.hide();
  rig.session.marks.hide();
  assert.deepEqual([rig.corners().map(o => o.visible), rig.vr.args('hide').length], [[false, false, false, false], 4]);
  // 再取景：换回白色
  rig.frame();
  assert.deepEqual(rig.corners()[0]?.image, markBitmap([255, 255, 255], 1));
  const vr = rig.vr;
  rig.session.stop();
  const calls = rig.backend.calls.length;
  rig.session.marks.busy(rect);
  rig.session.marks.hide();
  assert.deepEqual([rig.backend.calls.length, vr.closed], [calls, true]);
});

test('角标贴图出错时仅记录日志，仍正常显示', t => {
  const rig = connected(t);
  rig.vr.imageError = 9;
  rig.frame();
  assert.deepEqual([rig.logs, rig.corners().map(o => o.visible)], [['steamvr connected', 'warn: corner texture failed: 9'], [true, true, true, true]]);
  rig.session.stop();
});

// ---------- 断开 ----------

test('SteamVR 退出：断开，销毁悬浮窗口、释放设备，之后按探测间隔重新连接', t => {
  const rig = connected(t);
  const { vr, gpu } = rig;
  rig.step(2);
  vr.emit(EVENT_QUIT);
  rig.step();
  assert.deepEqual([rig.session.connected, rig.logs, rig.changed, rig.trail], [false, ['steamvr connected', 'steamvr disconnected'], 2, ['attach', 'detach']]);
  assert.deepEqual([vr.overlays.map(o => o.destroyed), vr.closed, gpu.disposed, vr.priority], [[true, true, true, true], true, true, 0]);
  // 断开时的次序：外部释放其占用的资源(设备仍有效) → 动作集优先级置为 0 → 销毁角标 → 释放设备 → 结束连接
  assert.deepEqual(rig.backend.calls.slice(-7).map(c => c.name), ['activate', 'destroy', 'destroy', 'destroy', 'destroy', 'dispose', 'shutdown']);
  const ticks = rig.ticks;
  rig.step(5);
  assert.equal(rig.ticks, ticks);
  rig.wait(PROBE);
  assert.deepEqual([rig.session.connected, rig.backend.links.length, rig.trail], [true, 2, ['attach', 'detach', 'attach']]);
  rig.session.stop();
});

test('取事件、取姿态、更新动作集、读按键、读力度出错都记一行并断开', t => {
  for (const name of ['events', 'poses', 'activate', 'button', 'axis'] as const) {
    const rig = connected(t);
    const { vr } = rig;
    vr.fail(name, `${name} 坏了`);
    rig.step();
    assert.deepEqual([rig.session.connected, rig.logs], [false, ['steamvr connected', `error: vr: ${name} 坏了`, 'steamvr disconnected']], name);
    assert.deepEqual([vr.overlays.every(o => o.destroyed), vr.closed, rig.trail], [true, true, ['attach', 'detach']]);
    rig.session.stop();
    t.mock.timers.reset();
    t.mock.restoreAll();
  }
});

test('每帧通知中抛出的错误(显卡设备丢失)同样导致断开', t => {
  const rig = connected(t);
  rig.onTick = () => { throw new FakeLost('显卡设备丢了'); };
  rig.step();
  assert.deepEqual([rig.session.connected, rig.logs], [false, ['steamvr connected', 'error: vr: 显卡设备丢了', 'steamvr disconnected']]);
  rig.session.stop();
});

test('取景框显示期间断开：外部释放资源之前发出 hide', t => {
  const rig = connected(t);
  rig.frame();
  rig.vr.emit(EVENT_QUIT);
  rig.step();
  assert.deepEqual(rig.trail, ['attach', 'show', 'hide', 'detach']);
  // 重新连接后手势重新计时：握把仍按住时也需重新按满设定时长
  rig.wait(PROBE);
  rig.grip('left', true);
  rig.grip('right', true);
  rig.step(25);
  assert.deepEqual(rig.trail, ['attach', 'show', 'hide', 'detach', 'attach']);
  rig.step();
  assert.equal(rig.trail.at(-1), 'show');
  rig.session.stop();
});

test('停用：断开并结束连接，不再探测；未连接时停用不记录日志', t => {
  const rig = connected(t);
  const { vr, gpu } = rig;
  rig.session.stop();
  assert.deepEqual([vr.closed, gpu.disposed, vr.overlays.every(o => o.destroyed), rig.logs, rig.changed], [true, true, true, ['steamvr connected', 'steamvr disconnected'], 2]);
  rig.wait(PROBE * 2);
  assert.deepEqual([rig.backend.probes, rig.backend.links.length], [1, 1]);
  rig.session.stop();
  assert.equal(rig.logs.length, 2);
});

// ---------- 眼睛的姿态和取图 ----------

test('一只眼这一帧的姿态和视锥：头显的姿态 × 眼睛相对头显的变换；头显姿态无效或未连接时返回空', t => {
  const rig = connected(t);
  assert.equal(rig.session.view(EYE_LEFT, 200, 100), null);
  // 头显绕 Y 转 90°：眼睛相对头显的偏移跟着头显转
  const turned: Mat34 = [0, 0, 1, 0, 0, 1, 0, 1.6, -1, 0, 0, 0];
  rig.vr.setPose(0, turned);
  rig.vr.heads[EYE_RIGHT] = at(0.032, 0, -0.01);
  rig.vr.frustums[EYE_RIGHT] = { left: -0.9, right: 1.1, top: -1.2, bottom: 1 };
  rig.step();
  const view = rig.session.view(EYE_RIGHT, 200, 100);
  assert.ok(view);
  near(view.head, turned);
  near(view.pose, [0, 0, 1, -0.01, 0, 1, 0, 1.6, -1, 0, 0, -0.032]);
  assert.deepEqual([view.frustum, view.width, view.height], [{ left: -0.9, right: 1.1, top: -1.2, bottom: 1 }, 200, 100]);
  near(rig.session.view(EYE_LEFT, 8, 4)?.pose ?? [], turned);
  rig.vr.setPose(0, null);
  rig.step();
  assert.equal(rig.session.view(EYE_RIGHT, 200, 100), null);
  rig.vr.setPose(0, HEAD);
  rig.step();
  rig.session.stop();
  assert.equal(rig.session.view(EYE_RIGHT, 200, 100), null);
});

// 一次取图：假的显卡、手动走的时间；眼睛在原点朝 -Z 看，图像 200 × 200，矩形在正前方 0.5 米
function grabbing(patch: { view?: EyeView | null } = {}) {
  const gpu = new FakeSnapGpu();
  const clock = { now: 0 };
  const sizes: [number, number][] = [];
  const base: EyeView = { head: IDENTITY, pose: IDENTITY, frustum: { left: -1, right: 1, top: -1, bottom: 1 }, width: 0, height: 0 };
  const rect: Rect = { center: [0, 0, -0.5], right: [1, 0, 0], up: [0, 1, 0], normal: [0, 0, 1], width: 0.4, height: 0.2 };
  let lost = false;   // 头显姿态已变为无效
  const grab = new Grab({
    now: () => clock.now,
    gpu,
    view: (eye, width, height) => {
      sizes.push([width, height]);
      if (lost) return null;
      if (patch.view !== undefined) return patch.view;
      return { ...base, pose: eye === EYE_LEFT ? at(-0.06, 0, 0) : IDENTITY, width, height };
    },
  }, EYE_RIGHT, rect);
  return { gpu, clock, sizes, grab, rect, lose: () => { lost = true; }, view: { ...base, width: 200, height: 200 } };
}
const PENDING: GrabStep = { kind: 'pending' };

test('取图：取得图像的帧计算裁剪区域并提交读回，读回完成后返回像素并释放图像', () => {
  const g = grabbing();
  assert.deepEqual(g.grab.step(), PENDING);
  const box = cropBox(g.view, g.rect);
  assert.deepEqual(box, { left: 52, top: 72, right: 148, bottom: 128 });
  assert.deepEqual([g.gpu.args('openEye'), g.sizes, g.gpu.images[0]?.reads, g.gpu.images[0]?.closed], [[[EYE_RIGHT], [EYE_LEFT]], [[200, 200], [200, 200]], [box, box], false]);
  const done = g.grab.step();
  assert.equal(done.kind, 'done');
  if (done.kind !== 'done') return;
  assert.deepEqual([done.box, done.view, done.bitmap.width, done.bitmap.height], [box, g.view, 96, 56]);
  // 像素是图像里那一块：红是 x、绿是 y
  const full = testImage(200, 200);
  assert.deepEqual([...done.bitmap.rgba.subarray(0, 4)], [52, 72, 0, 255]);
  assert.deepEqual([...done.bitmap.rgba.subarray(done.bitmap.rgba.length - 4)], [147, 127, 0, 255]);
  assert.deepEqual([...done.bitmap.rgba.subarray(96 * 4, 96 * 4 + 4)], [...full.rgba.subarray((73 * 200 + 52) * 4, (73 * 200 + 52) * 4 + 4)]);
  assert.equal(g.gpu.images[0]?.closed, true);
  // 结束后再次调用仍返回同一结果，不再访问显卡
  const calls = g.gpu.calls.length;
  assert.equal(g.grab.step(), done);
  assert.equal(g.gpu.calls.length, calls);
});

test('取图：读回未完成时每帧对各次读回仅查询一次、不阻塞；完成后才返回结果', () => {
  const g = grabbing();
  g.gpu.busy = true;
  for (let i = 0; i < 5; i++) assert.deepEqual(g.grab.step(), PENDING);
  assert.deepEqual([g.gpu.args('openEye').length, g.gpu.args('poll').length, g.gpu.images[0]?.closed], [2, 16, false]);
  g.gpu.busy = false;
  assert.equal(g.grab.step().kind, 'done');
  assert.deepEqual([g.gpu.args('poll').length, g.gpu.images[0]?.closed], [20, true]);
});

test('取图：读回提交后 2 秒仍未完成视为取图失败，释放图像', () => {
  const g = grabbing();
  g.gpu.busy = true;
  g.clock.now = 500;
  assert.deepEqual(g.grab.step(), PENDING);
  assert.equal(READ_MS, 2000);
  for (g.clock.now = 510; g.clock.now < 2500; g.clock.now += 10) assert.deepEqual(g.grab.step(), PENDING);
  assert.equal(g.gpu.images[0]?.closed, false);
  g.clock.now = 2500;
  assert.deepEqual(g.grab.step(), { kind: 'failed', fault: 'image', detail: 'readback not finished after 2000 ms' });
  assert.equal(g.gpu.images[0]?.closed, true);
  const calls = g.gpu.calls.length;
  assert.equal(g.grab.step().kind, 'failed');
  assert.equal(g.gpu.calls.length, calls);
});

test('取图：SteamVR 给不出图像时每 200 毫秒再取一次，第 3 次取到照常继续', () => {
  const g = grabbing();
  g.gpu.unready = 2;
  assert.deepEqual([GRAB_RETRY_MS, GRAB_TRIES], [200, 10]);
  assert.deepEqual(g.grab.step(), PENDING);
  // 未到重试时间的帧不取图
  for (g.clock.now = 10; g.clock.now < 200; g.clock.now += 10) assert.deepEqual(g.grab.step(), PENDING);
  assert.equal(g.gpu.args('openEye').length, 1);
  g.clock.now = 200;
  assert.deepEqual(g.grab.step(), PENDING);
  g.clock.now = 399;
  assert.deepEqual(g.grab.step(), PENDING);
  assert.deepEqual([g.gpu.args('openEye').length, g.gpu.images.length, g.sizes.length], [2, 0, 0]);
  g.clock.now = 400;
  assert.deepEqual(g.grab.step(), PENDING);
  assert.deepEqual([g.gpu.args('openEye').length, g.gpu.images.length, g.sizes.length], [4, 2, 2]);
  assert.equal(g.grab.step().kind, 'done');
});

test('取图：连续 10 次未取得图像视为取图失败', () => {
  const g = grabbing();
  g.gpu.unready = Infinity;
  const results: GrabStep[] = [];
  for (g.clock.now = 0; g.clock.now <= 1790; g.clock.now += 10) results.push(g.grab.step());
  assert.deepEqual([results.every(r => r.kind === 'pending'), g.gpu.args('openEye').length], [true, 9]);
  g.clock.now = 1800;
  assert.deepEqual(g.grab.step(), { kind: 'failed', fault: 'image', detail: 'no eye image after 10 tries' });
  g.clock.now = 5000;
  assert.equal(g.grab.step().kind, 'failed');
  assert.deepEqual([g.gpu.args('openEye').length, g.sizes.length], [10, 0]);
});

test('取图：头显姿态无效或取景矩形超出图像时视为取图失败(view)，释放图像', () => {
  const blind = grabbing({ view: null });
  assert.deepEqual(blind.grab.step(), { kind: 'failed', fault: 'view', detail: 'head pose is not valid' });
  assert.deepEqual([blind.gpu.images[0]?.closed, blind.gpu.images[0]?.reads], [true, []]);
  // 眼睛朝后看
  const away = grabbing({ view: { head: IDENTITY, pose: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0], frustum: { left: -1, right: 1, top: -1, bottom: 1 }, width: 200, height: 200 } });
  assert.deepEqual(away.grab.step(), { kind: 'failed', fault: 'view', detail: 'frame is outside the 200x200 eye image' });
  assert.deepEqual([away.gpu.images[0]?.closed, away.gpu.args('poll').length], [true, 0]);
});

test('取图：获取图像或读回出错时视为取图失败(image)并附带原因，释放图像', () => {
  const g = grabbing();
  g.grab.step();
  g.gpu.fail('poll', '读不回格式 24 的纹理');
  assert.deepEqual(g.grab.step(), { kind: 'failed', fault: 'image', detail: '读不回格式 24 的纹理' });
  assert.equal(g.gpu.images[0]?.closed, true);
  const early = grabbing();
  early.gpu.fail('openEye', 'GetResource 没有给出资源');
  assert.deepEqual(early.grab.step(), { kind: 'failed', fault: 'image', detail: 'GetResource 没有给出资源' });
  assert.equal(early.gpu.args('openEye').length, 1);
});

test('取图：显卡设备丢失时释放图像并抛出错误', () => {
  const g = grabbing();
  g.grab.step();
  g.gpu.isLost = true;
  assert.throws(() => g.grab.step(), FakeLost);
  assert.equal(g.gpu.images[0]?.closed, true);
  assert.equal(g.grab.step().kind, 'failed');
});

test('取图：同时取得另一只眼的图像；两遍读取的像素均相同即为同一帧，两只眼的图像均释放', () => {
  const g = grabbing();
  assert.deepEqual(g.grab.step(), PENDING);
  assert.deepEqual(g.gpu.images.map(i => [i.eye, i.reads.length]), [[EYE_RIGHT, 2], [EYE_LEFT, 2]]);
  const done = g.grab.step();
  if (done.kind !== 'done' || !done.pair) assert.fail('没有取得另一只眼');
  assert.deepEqual(done.pair.box, pairBox(g.view, { ...g.view, pose: at(-0.06, 0, 0) }, done.box));
  assert.deepEqual([done.pair.view.pose, done.pair.bitmap.width], [at(-0.06, 0, 0), done.pair.box.right - done.pair.box.left]);
  assert.deepEqual(g.gpu.images.map(i => i.closed), [true, true]);
});

test('取图：两次读取之间画面更新时重新读取；始终无法取得同一帧时仅返回主眼的图像', () => {
  // 每组依次读取主眼、另一只眼、主眼、另一只眼：前 updates 组在第 at 次读取之前换一帧
  for (const [updates, at] of [[2, 2], [2, 3], [2, 4], [Infinity, 3]] as const) {
    const g = grabbing();
    let reads = 0;
    g.gpu.onRead = () => {
      reads++;
      if ((reads - 1) % 4 === at - 1 && Math.ceil(reads / 4) <= updates) {
        const next = testImage(200, 200);
        next.rgba.fill(reads, 0, next.rgba.length);
        g.gpu.eye = next;
      }
    };
    let step = g.grab.step();
    for (let i = 0; i < 20 && step.kind === 'pending'; i++) step = g.grab.step();
    if (step.kind !== 'done') assert.fail('取图没有完成');
    assert.deepEqual([reads, step.pair !== null], updates === 2 ? [12, true] : [PAIR_TRIES * 4, false]);
    assert.deepEqual(g.gpu.images.map(i => i.closed), [true, true]);
  }
});

test('取图：无法取得另一只眼的图像时仅返回主眼的图像', () => {
  const g = grabbing();
  g.gpu.closedEyes = [EYE_LEFT];
  g.grab.step();
  const done = g.grab.step();
  assert.deepEqual([done.kind, done.kind === 'done' && done.pair], ['done', null]);
});

test('取图：重新读取时头显姿态无效，采用已读取完成的主眼图像', () => {
  const g = grabbing();
  let reads = 0;
  g.gpu.onRead = () => {
    if (++reads !== 3) return;
    g.gpu.eye = { ...testImage(200, 200), rgba: new Uint8Array(200 * 200 * 4) };
    g.lose();
  };
  g.grab.step();
  const kept = g.grab.step();
  assert.deepEqual([kept.kind, kept.kind === 'done' && kept.pair, g.gpu.images.map(i => i.closed)], ['done', null, [true, true]]);
});

test('取图：取消时释放图像和进行中的读回，之后不再访问显卡', () => {
  const g = grabbing();
  g.gpu.busy = true;
  g.grab.step();
  g.grab.step();
  g.grab.cancel();
  assert.equal(g.gpu.images[0]?.closed, true);
  const calls = g.gpu.calls.length;
  g.grab.cancel();
  assert.deepEqual([g.grab.step().kind, g.gpu.calls.length], ['failed', calls]);
  // 还没取到图像时取消
  const waiting = grabbing();
  waiting.gpu.unready = 1;
  waiting.grab.step();
  waiting.grab.cancel();
  waiting.clock.now = 1000;
  assert.deepEqual([waiting.grab.step().kind, waiting.gpu.args('openEye').length], ['failed', 1]);
});

// ---------- SteamVR 的清单和绑定 ----------

interface ActionManifest {
  default_bindings: { controller_type: string; binding_url: string }[];
  actions: { name: string; requirement: string; type: string }[];
  action_sets: { name: string; usage: string }[];
  localization: Record<string, string>[];
}
interface Bindings {
  controller_type: string;
  app_key: string;
  bindings: Record<string, { sources: { path: string; mode: string; parameters?: Record<string, string>; inputs: Record<string, { output: string }> }[] }>;
}
interface AppManifest {
  applications: { app_key: string; launch_type: string; is_dashboard_overlay: boolean; action_manifest_path: string }[];
}

test('动作清单：动作集和各动作的名称与源码中的常量一致，各语言的名称均已填写', () => {
  const m = json('actions.json') as ActionManifest;
  assert.deepEqual(m.action_sets, [{ name: ACTION_SET, usage: 'leftright' }, { name: MOVE_SET, usage: 'leftright' }]);
  assert.deepEqual(m.actions, [
    { name: ACTION_FRAME, requirement: 'mandatory', type: 'boolean' },
    { name: ACTION_SQUEEZE, requirement: 'optional', type: 'vector1' },
    { name: ACTION_SHOOT, requirement: 'mandatory', type: 'boolean' },
    { name: ACTION_STICK, requirement: 'optional', type: 'vector2' },
  ]);
  assert.deepEqual(m.localization.map(l => l['language_tag']), ['zh_cn', 'en_us']);
  for (const l of m.localization) assert.deepEqual(Object.keys(l), ['language_tag', ACTION_SET, ACTION_FRAME, ACTION_SQUEEZE, ACTION_SHOOT, MOVE_SET, ACTION_STICK]);
});

test('应用清单和各份绑定：应用键一样；两只手的握把 → frame、扳机 → shoot，报力度的手柄另有握把的力度 → squeeze，有摇杆的手柄另有摇杆 → stick', () => {
  const app = (json('manifest.vrmanifest') as AppManifest).applications;
  assert.deepEqual(app.map(a => [a.app_key, a.is_dashboard_overlay, a.action_manifest_path]), [[APP, true, 'actions.json']]);
  const listed = (json('actions.json') as ActionManifest).default_bindings;
  assert.deepEqual(listed.map(b => b.controller_type), ['knuckles', 'oculus_touch', 'pico_controller', 'vive_controller']);
  // 各手柄的握把力度在绑定里的模式和输入名；vive_controller 的握把只有按下和松开
  const analog: Record<string, { mode: string; input: string }> = {
    knuckles: { mode: 'force_sensor', input: 'force' },
    oculus_touch: { mode: 'trigger', input: 'pull' },
    pico_controller: { mode: 'trigger', input: 'pull' },
  };
  // vive_controller 的触摸板在触碰时即有读数，不作为移动的依据
  const sticks: Record<string, string> = { knuckles: 'thumbstick', oculus_touch: 'joystick', pico_controller: 'joystick' };
  for (const { controller_type, binding_url } of listed) {
    assert.equal(binding_url, `bindings_${controller_type}.json`);
    const b = json(binding_url) as Bindings;
    assert.deepEqual([b.controller_type, b.app_key, Object.keys(b.bindings)], [controller_type, APP, sticks[controller_type] ? [ACTION_SET, MOVE_SET] : [ACTION_SET]]);
    assert.deepEqual(b.bindings[MOVE_SET]?.sources, sticks[controller_type] && ['right', 'left'].map(hand => (
      { path: `/user/hand/${hand}/input/${sticks[controller_type]}`, mode: 'joystick', inputs: { position: { output: ACTION_STICK.toLowerCase() } } }
    )));
    const all = b.bindings[ACTION_SET]?.sources ?? [];
    const force = analog[controller_type];
    assert.deepEqual(all.filter(s => s.mode !== 'button').map(s => [s.path, s.mode, s.inputs]), force
      ? ['right', 'left'].map(hand => [`/user/hand/${hand}/input/grip`, force.mode, { [force.input]: { output: ACTION_SQUEEZE.toLowerCase() } }])
      : []);
    const sources = all.filter(s => s.mode === 'button');
    assert.deepEqual(sources.map(s => [s.path, s.mode, s.inputs]).sort(), [
      ['/user/hand/left/input/grip', 'button', { click: { output: ACTION_FRAME.toLowerCase() } }],
      ['/user/hand/left/input/trigger', 'button', { click: { output: ACTION_SHOOT.toLowerCase() } }],
      ['/user/hand/right/input/grip', 'button', { click: { output: ACTION_FRAME.toLowerCase() } }],
      ['/user/hand/right/input/trigger', 'button', { click: { output: ACTION_SHOOT.toLowerCase() } }],
    ]);
    for (const s of sources) {
      if (s.path.endsWith('/trigger')) assert.deepEqual(s.parameters, { click_activate_threshold: '0.7', click_deactivate_threshold: '0.55' });
      else assert.deepEqual(s.parameters, controller_type === 'knuckles' ? { force_input: 'force', touchy_click: 'true' } : undefined);
    }
  }
});

// ---------- 译文的悬浮窗口 ----------

const BLOCKS: Block[] = [{ x: 10, y: 20, width: 300, height: 40, line: 30, text: '你好', align: 'left', bg: '#000000', fg: '#ffffff' }];
const QUAD = { pose: at(0, 1.6, -1.5), meters: 1.2, head: HEAD };
const PAGE = { width: 1280, height: 720 };

// 一块接在假的 SteamVR 和显卡上的译文悬浮窗口；时钟手动走
function layerRig() {
  const r = {
    now: 0,
    logs: [] as string[],
    feeds: [] as FakeFeed[],
    opened: [] as { width: number; height: number }[],
    sent: [] as Sheet[],
    vr: new FakeSnapVr(),
    gpu: new FakeSnapGpu(),
    display: readSettings({}, 'zh-Hans').display,
    layer: null as unknown as Layer,
    get feed(): FakeFeed {
      return r.feeds.at(-1) ?? assert.fail('译文页没开');
    },
    get overlay() {
      return r.vr.find(`${APP}:result`) ?? assert.fail('没有译文的悬浮窗口');
    },
    get rev(): number {
      return r.sent.at(-1)?.rev ?? assert.fail('没发过内容');
    },
    // 译文页回执最近一版(回执有效时请求页面重绘一帧，该帧由测试提供)
    ack(size = PAGE): void {
      r.layer.drawn({ rev: r.rev, ...size });
    },
    // 开页、画一版、回执、交一帧并复制完：译文显示出来
    present(seq: number): void {
      r.layer.open(QUAD, PAGE);
      r.layer.draw(BLOCKS);
      r.ack();
      r.feed.push(seq, PAGE.width, PAGE.height);
      r.layer.tick();
      r.layer.tick();
    },
  };
  r.layer = new Layer({
    now: () => r.now,
    log: (text, level) => { r.logs.push(level ? `${level}: ${text}` : text); },
    key: `${APP}:result`,
    open: size => {
      r.opened.push(size);
      const feed = new FakeFeed();
      r.feeds.push(feed);
      return feed;
    },
    send: sheet => { r.sent.push(sheet); },
    display: () => r.display,
  });
  r.layer.attach(r.vr, r.gpu);
  return r;
}

test('译文：连接时创建隐藏的悬浮窗口和进度查询；首次截图时打开译文页，之后仅调整页面宽高', () => {
  const r = layerRig();
  assert.deepEqual([RESULT_SORT, SHEET_FPS, r.overlay.sort, r.overlay.visible, r.gpu.live().map(o => o.kind), r.opened], [5, 10, 5, false, ['query'], []]);
  r.layer.open(QUAD, PAGE);
  assert.deepEqual([r.opened, r.overlay.pose, r.overlay.meters, r.feed.sizes], [[PAGE], QUAD.pose, 1.2, []]);
  r.layer.open({ pose: at(1, 1, -2), meters: 0.8, head: HEAD }, { width: 640, height: 1280 });
  assert.deepEqual([r.opened.length, r.feed.sizes, r.overlay.pose, r.overlay.meters], [1, [[640, 1280]], at(1, 1, -2), 0.8]);
});

test('译文：留在空间里时放在译文平面上；跟随视线时跟着头显、在视野正中，离头显的距离和宽度一样', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  assert.deepEqual([r.overlay.device, r.overlay.pose, r.overlay.meters, r.vr.args('placeOn')], [null, QUAD.pose, 1.2, []]);
  r.display = { ...r.display, pin: 'head' };
  // 头显在 (0.2, 1.6, 0.5)、向左转了 90°(朝 -X 看)；译文平面在它前方 1.2 米、偏下 0.9 米处，离它 1.5 米
  const head: Mat34 = [0, 0, 1, 0.2, 0, 1, 0, 1.6, -1, 0, 0, 0.5];
  r.layer.open({ pose: [0, 0, 1, -1, 0, 1, 0, 0.7, -1, 0, 0, 0.5], meters: 0.9, head }, PAGE);
  assert.deepEqual([r.overlay.device, r.overlay.meters, r.vr.args('place').length], [0, 0.9, 1]);
  near(r.overlay.pose, at(0, 0, -1.5));
});

test('译文：纹理按预乘透明度绘制；底色不透明度随每一版内容发送给译文页，重新发送时同样包含', () => {
  const r = layerRig();
  assert.equal(r.overlay.premultiplied, true);
  r.display = { ...r.display, backdrop: 0.3 };
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.layer.resend();
  assert.deepEqual(r.sent.map(s => s.backdrop), [0.3, 0.3]);
});

test('译文：live 表示悬浮窗口正在显示且译文页已打开；取景、清空、断开或页面被宿主回收后为 false', () => {
  const r = layerRig();
  assert.equal(r.layer.live, false);
  r.present(1);
  assert.equal(r.layer.live, true);
  r.layer.show(false);
  assert.equal(r.layer.live, false);
  r.layer.show(true);
  assert.equal(r.layer.live, true);
  r.layer.clear();
  assert.equal(r.layer.live, false);
  // 页面被回收：悬浮窗口保留最后一帧画面，但无法绘制新内容
  r.present(2);
  r.feed.tell('gone', 'taken over');
  assert.deepEqual([r.overlay.visible, r.layer.live], [true, false]);
  r.present(3);
  assert.equal(r.layer.live, true);
  r.layer.detach();
  assert.equal(r.layer.live, false);
});

test('译文：内容发送给译文页并保持绘制；回执之前到达的帧即使已复制也不显示，回执之后到达的帧复制完成后显示', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  assert.deepEqual([r.sent, r.feed.painting], [[{ rev: 1, ...PAGE, backdrop: 1, blocks: BLOCKS }], [true]]);
  r.feed.push(1, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.deepEqual([r.overlay.visible, r.feed.released, r.gpu.closed, r.overlay.texture !== null], [false, [1], [1n], true]);
  r.ack();
  r.layer.tick();
  assert.equal(r.overlay.visible, false);
  r.feed.push(2, PAGE.width, PAGE.height);
  r.layer.tick();
  assert.equal(r.overlay.visible, false);
  r.layer.tick();
  assert.deepEqual([r.overlay.visible, r.feed.released, r.gpu.closed], [true, [1, 2], [1n, 2n]]);
  const texture = r.gpu.objects.find(o => o.kind === 'texture');
  assert.deepEqual([texture?.kind === 'texture' && [texture.width, texture.height, texture.frames], r.overlay.texture === texture], [[1280, 720, [1n, 2n]], true]);
  assert.deepEqual(r.gpu.live().map(o => o.kind), ['query', 'texture']);
});

test('译文：显示后页面继续绘制 500 毫秒后停止；下次发送内容时恢复，期间保持显示原有画面', () => {
  const r = layerRig();
  r.present(1);
  // 发送内容时保持页面绘制；收到回执时暂停后恢复绘制，使页面重绘一帧
  assert.deepEqual([LINGER_MS, r.overlay.visible, r.feed.painting], [500, true, [true, false, true]]);
  r.now = 499;
  r.layer.tick();
  assert.equal(r.feed.painting.length, 3);
  r.now = 500;
  r.layer.tick();
  assert.deepEqual(r.feed.painting.slice(3), [false]);
  r.layer.draw([...BLOCKS, ...BLOCKS]);
  assert.deepEqual([r.feed.painting.slice(4), r.rev, r.overlay.visible], [[true], 2, true]);
  // 新的一版的回执和帧到了之后重新计时
  r.ack();
  r.feed.push(2, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  r.now = 999;
  r.layer.tick();
  assert.deepEqual(r.feed.painting.slice(5), [false, true]);
  r.now = 1000;
  r.layer.tick();
  assert.deepEqual(r.feed.painting.slice(7), [false]);
});

test('译文：本版内容的帧先于回执到达且之后页面不再输出帧：收到回执时请求页面重绘一帧，该帧复制完成后显示', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.feed.push(1, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.deepEqual([r.overlay.visible, r.feed.painting], [false, [true]]);
  r.ack();
  assert.deepEqual(r.feed.painting, [true, false, true]);
  // 同一版本的回执再次到达(页面宽高变化时会再次回执)时不再请求重绘
  r.ack();
  assert.equal(r.feed.painting.length, 3);
  r.layer.tick();
  assert.equal(r.overlay.visible, false);
  r.feed.push(2, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.deepEqual([r.overlay.visible, r.logs], [true, []]);
  r.now = FRAME_MS;
  r.layer.tick();
  assert.deepEqual(r.logs, []);
});

test('译文：回执到了 2 秒还没有它之后的帧，记一行错误并停画；之后到的帧照常显示', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.now = 100;
  r.ack();
  r.now = 100 + FRAME_MS - 1;
  r.layer.tick();
  assert.deepEqual([FRAME_MS, r.logs], [2000, []]);
  r.now += 1;
  r.layer.tick();
  assert.deepEqual([r.logs, r.feed.painting, r.overlay.visible], [['error: the translation page drew revision 1 but no frame of it arrived in 2000 ms'], [true, false, true, false], false]);
  r.layer.tick();
  assert.equal(r.logs.length, 1);
  r.feed.push(1, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.equal(r.overlay.visible, true);
});

test('译文：回执中的页面宽高与预期各相差 4 像素以内视为一致，超出则不一致', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.ack({ width: PAGE.width - SIZE_SLACK - 1, height: PAGE.height });
  r.ack({ width: PAGE.width, height: PAGE.height + SIZE_SLACK + 1 });
  assert.deepEqual([SIZE_SLACK, r.feed.painting], [4, [true]]);
  r.ack({ width: PAGE.width - 1, height: PAGE.height + SIZE_SLACK });
  assert.deepEqual(r.feed.painting, [true, false, true]);
  r.feed.push(1, PAGE.width - 1, PAGE.height + SIZE_SLACK);
  r.layer.tick();
  r.layer.tick();
  assert.equal(r.overlay.visible, true);
});

test('译文：页面宽高未变化时，下一次截图无需等待宿主报告尺寸，依据回执显示', () => {
  const r = layerRig();
  r.present(1);
  r.layer.clear();
  assert.deepEqual([r.overlay.visible, r.sent.at(-1)], [false, { rev: 2, ...PAGE, backdrop: 1, blocks: [] }]);
  r.layer.open(QUAD, PAGE);
  assert.deepEqual([r.opened.length, r.feed.sizes], [1, [[PAGE.width, PAGE.height]]]);
  r.layer.draw(BLOCKS);
  r.ack();
  r.feed.push(2, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.equal(r.overlay.visible, true);
});

test('译文：清空后的版本绘制完成也不显示；下一次截图的首个版本需要其自身的回执', () => {
  const r = layerRig();
  r.present(1);
  r.layer.clear();
  r.ack();
  r.feed.push(2, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.equal(r.overlay.visible, false);
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.layer.tick();
  assert.equal(r.overlay.visible, false);
  r.ack();
  r.feed.push(3, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.equal(r.overlay.visible, true);
});

test('译文：不是最近一版的回执、宽高不对的回执不算；宽高比不对的帧不算这一版的', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.layer.drawn({ rev: r.rev - 1, ...PAGE });
  r.layer.drawn({ rev: r.rev, width: 640, height: 1280 });
  r.feed.push(1, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.equal(r.overlay.visible, false);
  r.ack();
  r.feed.push(2, 640, 1280);
  r.layer.tick();
  r.layer.tick();
  assert.equal(r.overlay.visible, false);
  // 纹理倍数不是 1 时帧的像素数不同、宽高比一样：算这一版的
  r.feed.push(3, PAGE.width * 2, PAGE.height * 2);
  r.layer.tick();
  r.layer.tick();
  assert.equal(r.overlay.visible, true);
  const textures = r.gpu.objects.filter(o => o.kind === 'texture');
  assert.deepEqual(textures.map(o => [o.kind === 'texture' && o.width, o.released]), [[1280, true], [640, true], [2560, false]]);
});

test('译文：3 秒没有对得上的回执记一行错误并停画；页面还在加载时不算时间', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.feed.state = 'loading';
  r.layer.draw(BLOCKS);
  r.now = ACK_MS + 500;
  r.layer.tick();
  assert.deepEqual(r.logs, []);
  r.feed.state = 'ready';
  r.layer.drawn({ rev: r.rev, width: 1000, height: 700 });
  r.now += ACK_MS - 1;
  r.layer.tick();
  assert.deepEqual([r.logs, r.feed.painting], [[], [true]]);
  r.now += 1;
  r.layer.tick();
  assert.deepEqual([ACK_MS, r.logs, r.feed.painting], [3000, ['error: the translation page did not draw revision 1 at 1280x720 in 3000 ms, it drew at 1000x700'], [true, false]]);
  r.layer.tick();
  assert.equal(r.logs.length, 1);
});

test('译文：页面无法打开或被宿主回收时记录一行日志，释放把手和持有的帧，下一次截图时打开新页面', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  const first = r.feed;
  first.push(1, PAGE.width, PAGE.height);
  first.tell('failed', 'no such entry');
  assert.deepEqual([r.logs, first.closed, first.released, r.gpu.closed], [['error: the translation page cannot open: no such entry'], true, [1], [1n]]);
  // 把手释放后：本次内容不发送，忽略其状态和帧，到达时限也不记录错误
  r.layer.draw(BLOCKS);
  first.tell('gone', 'closed');
  first.push(2, PAGE.width, PAGE.height);
  r.now = ACK_MS + FRAME_MS;
  r.layer.tick();
  assert.deepEqual([r.sent.length, r.logs.length, r.gpu.args('beginCopy').length, first.sizes, first.released], [1, 1, 0, [], [1, 2]]);
  // 下一次截图开新的页面，照常显示
  r.present(3);
  assert.deepEqual([r.opened.length, r.feed !== first, r.overlay.visible], [2, true, true]);
  // 显示中的页面被宿主回收：保留当前画面，下一次截图时打开新页面
  const second = r.feed;
  second.tell('gone', 'taken over');
  assert.deepEqual([r.logs.at(-1), second.closed, r.overlay.visible], ['warn: the translation page is gone: taken over', true, true]);
  r.present(4);
  assert.deepEqual([r.opened.length, r.feed !== second, r.overlay.visible, r.logs.length], [3, true, true, 2]);
});

test('译文：某一帧无法复制(显卡设备未丢失)时仅丢弃该帧，同一原因仅记录一行错误；之后的帧正常显示', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.ack();
  r.feed.push(1, PAGE.width, PAGE.height);
  r.gpu.closeHandle(1n);                    // 这一帧的句柄打不开
  r.layer.tick();
  r.layer.tick();
  assert.deepEqual([r.logs, r.feed.released, r.overlay.visible], [['error: cannot copy a frame of the translation page: 共享纹理句柄 1 已关闭'], [1], false]);
  r.feed.push(2, PAGE.width, PAGE.height);
  r.gpu.closeHandle(2n);
  r.layer.tick();
  r.feed.push(3, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.deepEqual([r.logs.length, r.feed.released, r.overlay.visible], [2, [1, 2, 3], true]);
  assert.match(r.logs[1] ?? '', /句柄 2 /);
  assert.deepEqual(r.gpu.live().map(o => o.kind), ['query', 'texture']);
});

test('译文：SteamVR 拒绝纹理时不显示，同一错误码仅记录一行错误；接受后的帧正常显示', () => {
  const r = layerRig();
  r.vr.textureError = 22;
  r.present(1);
  assert.deepEqual([r.overlay.visible, r.logs], [false, ['error: SteamVR rejected the translation texture: error 22']]);
  // 这一版的回执和帧都到过了：不再记「没有帧」
  r.now = FRAME_MS + ACK_MS;
  r.layer.tick();
  r.feed.push(2, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.deepEqual([r.overlay.visible, r.logs.length], [false, 1]);
  r.vr.textureError = 0;
  r.feed.push(3, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  assert.deepEqual([r.overlay.visible, r.logs.length], [true, 1]);
});

test('译文：仅保留最新一帧，复制未完成时不提交下一帧；宿主丢弃的帧关闭句柄、不归还', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.feed.push(1, PAGE.width, PAGE.height);
  r.feed.push(2, PAGE.width, PAGE.height);
  assert.deepEqual([r.feed.released, r.gpu.closed], [[1], [1n]]);
  r.gpu.busy = true;
  r.layer.tick();
  r.feed.push(3, PAGE.width, PAGE.height);
  r.feed.push(4, PAGE.width, PAGE.height);
  r.layer.tick();
  assert.deepEqual([r.gpu.args('beginCopy').length, r.feed.released], [1, [1, 3]]);
  // 正在复制的第 2 帧和待处理的第 4 帧被宿主丢弃
  r.feed.dropped(2);
  r.feed.dropped(4);
  r.gpu.busy = false;
  r.layer.tick();
  r.layer.tick();
  assert.deepEqual([r.gpu.args('beginCopy').length, r.feed.released, r.gpu.closed], [2, [1, 3], [1n, 3n, 2n, 4n]]);
  assert.deepEqual(r.gpu.live().map(o => o.kind), ['query', 'texture']);
});

test('译文：取景时禁止显示，取消取景时恢复显示；清空后隐藏并清空页面', () => {
  const r = layerRig();
  r.present(1);
  r.layer.show(false);
  assert.equal(r.overlay.visible, false);
  r.layer.show(true);
  assert.equal(r.overlay.visible, true);
  r.layer.clear();
  assert.deepEqual([r.overlay.visible, r.sent.at(-1)?.blocks], [false, []]);
});

test('译文：页面重新加载好时把最近一版再发一次，等它的回执', () => {
  const r = layerRig();
  r.present(1);
  r.now = LINGER_MS;
  r.layer.tick();
  r.layer.resend();
  assert.deepEqual([r.sent.length, r.sent.at(-1), r.feed.painting.slice(3)], [2, { rev: 1, ...PAGE, backdrop: 1, blocks: BLOCKS }, [false, true]]);
  r.ack();
  r.feed.push(2, PAGE.width, PAGE.height);
  r.layer.tick();
  r.layer.tick();
  r.now += LINGER_MS;
  r.layer.tick();
  assert.deepEqual([r.overlay.visible, r.feed.painting.slice(5)], [true, [false, true, false]]);
});

test('译文：断开时归还持有的帧，释放纹理、查询和悬浮窗口，关闭译文页；重新连接时重新打开页面', () => {
  const r = layerRig();
  r.present(1);
  r.gpu.busy = true;
  r.feed.push(2, PAGE.width, PAGE.height);
  r.layer.tick();
  r.feed.push(3, PAGE.width, PAGE.height);
  const [feed, overlay] = [r.feed, r.overlay];
  r.layer.detach();
  assert.deepEqual([r.gpu.live(), feed.released, r.gpu.closed, feed.closed, overlay.destroyed], [[], [1, 2, 3], [1n, 2n, 3n], true, true]);
  // 断开后不再访问任何资源
  const calls = r.vr.calls.length + r.gpu.calls.length;
  r.layer.tick();
  r.layer.draw(BLOCKS);
  r.layer.open(QUAD, PAGE);
  r.layer.clear();
  r.layer.detach();
  assert.deepEqual([r.vr.calls.length + r.gpu.calls.length, r.opened.length], [calls, 1]);

  r.vr = new FakeSnapVr();
  r.gpu = new FakeSnapGpu();
  r.layer.attach(r.vr, r.gpu);
  r.present(1);
  assert.deepEqual([r.opened.length, r.overlay.visible, r.feeds.length], [2, true, 2]);
});

test('译文：复制时显卡设备丢失，归还该帧并抛出错误', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.feed.push(1, PAGE.width, PAGE.height);
  r.gpu.isLost = true;
  assert.throws(() => r.layer.tick(), FakeLost);
  assert.deepEqual(r.feed.released, [1]);
});
