// 截图翻译经 ctx.xr 的部分(components/screen-translate/src/session.ts、marks.ts、grab.ts、layer.ts)：用假的把手逐帧推进。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { XrEye, XrLayer, XrLayerState } from '@konkon-lab/foxpanel-sdk';
import type { Block, Sheet } from '../components/screen-translate/src/blocks.ts';
import { cornerPoses, cropBox, frameRect, MARK_METERS, pairBox, type Rect } from '../components/screen-translate/src/frame.ts';
import { grab, GRAB_RETRY_MS, GRAB_TRIES, PAIR_TRIES, PROBE, STRIPS, stripsOf, type GrabResult } from '../components/screen-translate/src/grab.ts';
import { ACK_MS, FRAME_MS, Layer, RESULT_SORT, SHEET_FPS, SIZE_SLACK } from '../components/screen-translate/src/layer.ts';
import { BUSY_COLOR, cornerBitmap, MARK_IMAGES, MARK_SORT, markBitmap } from '../components/screen-translate/src/marks.ts';
import { ACTION_FRAME, ACTION_SET, ACTION_SHOOT, ACTION_SQUEEZE, ACTION_STICK, MOVE_SET, STICK_MIN } from '../components/screen-translate/src/session.ts';
import { readSettings } from '../components/screen-translate/src/settings.ts';
import { IDENTITY, type Mat34 } from '../components/_shared/mat.ts';
import { mergeActions, readFragment } from '../src/xr/actions.ts';
import { APP, at, connected, defaultRect, FakeEyes, FakeFeed, HEAD, LEFT, near, Rig, RIGHT, settle, testImage } from './screen-translate-helpers.ts';

const DIR = path.resolve(import.meta.dirname, '..', 'components', 'screen-translate');
const json = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(DIR, 'vr', name), 'utf8'));
const kinds = (rig: Rig): string[] => rig.events.map(e => e.kind);

// ---------- 取用和连接 ----------

test('取用：要站立空间的姿态和眼睛图像；上传两张角标图像，写四个隐藏的角标和两个都不挡住游戏的动作集；第一份 tracking 的快照算连上', t => {
  const rig = new Rig(t);
  rig.session.start();
  rig.session.start();
  assert.deepEqual(rig.xr.options, [{ spaces: ['standing'], eyes: true }]);
  const white = markBitmap([255, 255, 255], 1);
  assert.deepEqual([rig.handle.imageWrites, rig.handle.images.get(MARK_IMAGES.frame), rig.handle.images.get(MARK_IMAGES.busy)], [
    [MARK_IMAGES.frame, MARK_IMAGES.busy], white, markBitmap(BUSY_COLOR, 1),
  ]);
  assert.deepEqual(rig.handle.layers.map(l => [l.key, l.shown, l.place, l.sort, l.meters, l.source]), [0, 1, 2, 3].map(i => [`corner.${i}`, false, null, MARK_SORT, MARK_METERS, { image: MARK_IMAGES.frame }]));
  assert.deepEqual(rig.handle.setWrites, [[{ name: ACTION_SET, block: false }, { name: MOVE_SET, block: false }]]);
  assert.equal(rig.session.connected, false);
  rig.step();
  assert.deepEqual([rig.session.connected, rig.logs, rig.changed, rig.trail], [true, ['steamvr connected'], 1, []]);
  rig.step(4);
  // 没有变化时期望状态不重写
  assert.deepEqual([rig.ticks, rig.events, rig.handle.setWrites.length, rig.handle.layerWrites.length], [5, [], 1, 1]);
  rig.session.stop();
});

test('断开：断开事件或 off 的快照算断开，记一行、通知；之后来了 tracking 的快照算重新连上', t => {
  const rig = connected(t);
  rig.xr.disconnect();
  assert.deepEqual([rig.session.connected, rig.logs, rig.changed, rig.trail], [false, ['steamvr connected', 'steamvr disconnected'], 2, ['detach']]);
  const ticks = rig.ticks;
  rig.step(3);
  assert.deepEqual([rig.ticks, rig.logs.length], [ticks, 2]);
  rig.xr.tracking = true;
  rig.step();
  assert.deepEqual([rig.session.connected, rig.trail, rig.changed], [true, ['detach'], 3]);
  // 只来了 off 的快照
  rig.xr.tracking = false;
  rig.step();
  assert.deepEqual([rig.session.connected, rig.trail], [false, ['detach', 'detach']]);
  rig.session.stop();
});

test('取景框显示期间断开：外部释放之前发出 hide，角标收起、不再挡住游戏；重新连上后手势重新计时', t => {
  const rig = connected(t);
  rig.frame();
  assert.equal(rig.xr.blocked, true);
  rig.xr.disconnect();
  assert.deepEqual([rig.trail, rig.corners().map(c => c.shown), rig.xr.blocked], [['show', 'hide', 'detach'], [false, false, false, false], false]);
  rig.xr.tracking = true;
  rig.step(25);
  assert.deepEqual(rig.trail, ['show', 'hide', 'detach']);
  rig.step();
  assert.equal(rig.trail.at(-1), 'show');
  rig.session.stop();
});

test('停用：连着时先断开再放掉把手；之后的快照不再处理，再停用不做', t => {
  const rig = connected(t);
  const handle = rig.handle;
  rig.session.stop();
  assert.deepEqual([handle.released, rig.logs, rig.changed, rig.trail], [true, ['steamvr connected', 'steamvr disconnected'], 2, ['detach']]);
  rig.session.stop();
  const idle = new Rig(t);
  idle.session.start();
  idle.session.stop();
  assert.deepEqual([idle.handle.released, idle.logs], [true, []]);
});

test('每帧通知中抛出的错误记一行(连着同样的只记一次)，不断开；每次出错后像断开再连上一样从头开始', t => {
  const rig = connected(t);
  rig.onTick = () => { throw new Error('坏了'); };
  rig.step(3);
  assert.deepEqual([rig.session.connected, rig.logs, rig.changed], [true, ['steamvr connected', 'error: vr: 坏了'], 1]);
  assert.deepEqual(rig.trail, ['detach', 'detach', 'detach']);
  rig.onTick = () => undefined;
  rig.step();
  rig.onTick = () => { throw new Error('坏了'); };
  rig.step();
  assert.equal(rig.logs.filter(l => l === 'error: vr: 坏了').length, 2);
  rig.session.stop();
});

test('一帧出错时取景框还在：先收起再从头开始，角标隐藏，动作集不挡住游戏', t => {
  const rig = connected(t);
  rig.frame();
  assert.equal(rig.xr.blocked, true);
  rig.onTick = () => { throw new Error('坏了'); };
  rig.step();
  assert.deepEqual([rig.trail, rig.corners().map(c => c.shown), rig.xr.blocked], [['show', 'move', 'hide', 'detach'], [false, false, false, false], false]);
  rig.session.stop();
});

test('最新一帧头显的姿态：无效或断开时为空', t => {
  const rig = connected(t);
  near(rig.session.headPose() ?? [], HEAD);
  rig.xr.poses.head = null;
  rig.step();
  assert.equal(rig.session.headPose(), null);
  rig.xr.poses.head = HEAD;
  rig.step();
  rig.xr.disconnect();
  assert.equal(rig.session.headPose(), null);
  rig.session.stop();
});

// ---------- 手势 ----------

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
  assert.deepEqual(kinds(rig), ['show']);
  // 按住后力度略有下降仍视为按住
  rig.squeeze('left', 0.7);
  rig.step();
  assert.deepEqual(kinds(rig), ['show', 'move']);
  rig.squeeze('left', 0.6);
  rig.step(11);
  assert.deepEqual(kinds(rig), ['show', 'move']);
  rig.step();
  assert.deepEqual(kinds(rig), ['show', 'move', 'hide']);
  rig.session.stop();
});

test('握把的力度：截图后力度降至设定值以下但未完全松开时继续挡住游戏，扳机不计为非取景时的按下；完全松开后解除', t => {
  const rig = connected(t);
  for (const side of ['left', 'right'] as const) rig.squeeze(side, 0.8);
  rig.step(26);
  rig.trigger('right', true);
  rig.step();
  assert.equal(rig.events.at(-1)?.kind, 'capture');
  rig.trigger('right', false);
  for (const side of ['left', 'right'] as const) rig.squeeze(side, 0.3);
  rig.step(3);
  assert.equal(rig.xr.blocked, true);
  rig.trigger('left', true);
  rig.step();
  rig.trigger('left', false);
  rig.step();
  assert.deepEqual([rig.pulls, rig.xr.blocked], [0, true]);
  for (const side of ['left', 'right'] as const) rig.squeeze(side, 0.004);
  rig.step();
  assert.equal(rig.xr.blocked, false);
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
  assert.deepEqual(kinds(rig), ['show']);
  // 松开取景键就取消
  for (const side of ['left', 'right'] as const) rig.grip(side, false);
  rig.step(12);
  assert.deepEqual(kinds(rig), ['show', 'hide']);
  rig.step(2);
  for (const side of ['left', 'right'] as const) rig.squeeze(side, 0.6);
  rig.step(26);
  assert.deepEqual(kinds(rig), ['show', 'hide', 'show']);
  rig.session.stop();
});

test('无法确定取景键来自哪个按键时，提供力度的手柄仅按力度判断', t => {
  const rig = connected(t);
  for (const side of ['left', 'right'] as const) {
    rig.bindFrame(side, 0);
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
  assert.deepEqual(kinds(rig), ['show']);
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
  assert.deepEqual(kinds(rig), ['show']);
  rig.session.stop();
});

test('挡住游戏：启用时，出框的那一帧起到按键完全松开都挡住，之后不挡；只在变了时写动作集', t => {
  const rig = connected(t);
  rig.grip('left', true);
  rig.grip('right', true);
  rig.step(25);
  assert.equal(rig.xr.blocked, false);
  rig.step();
  assert.deepEqual([kinds(rig), rig.xr.blocked], [['show'], true]);
  // 截图后握把仍按住：继续挡住
  rig.trigger('right', true);
  rig.step();
  assert.deepEqual([rig.events.at(-1)?.kind, rig.xr.blocked], ['capture', true]);
  rig.step(3);
  rig.grip('left', false);
  rig.grip('right', false);
  rig.trigger('right', false);
  rig.step();
  assert.equal(rig.xr.blocked, false);
  assert.deepEqual(rig.handle.setWrites.map(s => s[0]?.block), [false, true, false]);
  assert.deepEqual(rig.handle.setWrites.map(s => s[1]), [{ name: MOVE_SET, block: false }, { name: MOVE_SET, block: false }, { name: MOVE_SET, block: false }]);
  rig.session.stop();
});

test('非取景时按下扳机：由松开变为按下的帧通知一次，不挡住游戏；双手握把按住等待取景框、取景中截图、按键未完全松开期间的按下不通知', t => {
  const rig = connected(t);
  rig.trigger('left', true);
  rig.step(5);
  assert.equal(rig.pulls, 1);
  rig.trigger('left', false);
  rig.step();
  rig.trigger('right', true);
  rig.step();
  assert.deepEqual([rig.pulls, rig.events, rig.handle.setWrites.length], [2, [], 1]);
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
  assert.deepEqual([rig.pulls, kinds(rig)], [2, ['show', 'capture']]);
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
  rig.xr.tilt(ACTION_STICK, 'left', { x: 0.2, y: -0.2 });
  rig.step(2);
  assert.equal(rig.moves, 0);
  rig.xr.tilt(ACTION_STICK, 'left', { x: 0, y: -STICK_MIN });
  rig.step(2);
  assert.equal(rig.moves, 2);
  rig.xr.tilt(ACTION_STICK, 'left', { x: 0, y: 0 });
  rig.xr.tilt(ACTION_STICK, 'right', { x: 1, y: 0 });
  rig.frame();
  const { moves } = rig;
  rig.step();
  assert.deepEqual([rig.moves, rig.xr.blocked], [moves + 1, true]);
  rig.session.stop();
});

test('挡住游戏：设置关闭时一直不挡，手势正常识别', t => {
  const rig = connected(t);
  rig.blockInput = false;
  rig.frame();
  rig.step(3);
  rig.trigger('left', true);
  rig.step(2);
  assert.deepEqual([rig.handle.setWrites.length, rig.xr.blocked], [1, false]);
  assert.deepEqual(kinds(rig), ['show', 'move', 'move', 'move', 'capture']);
  rig.session.stop();
});

test('取景矩形不成立(一只手没有姿态、手不在面前)时握把按多久都不出框', t => {
  const rig = connected(t);
  rig.xr.poses.left = null;
  rig.grip('left', true);
  rig.grip('right', true);
  rig.step(40);
  rig.xr.poses.left = at(-0.15, 1.5, 0.4);
  rig.xr.poses.right = at(0.15, 1.7, 0.4);
  rig.step(40);
  assert.equal(rig.events.length, 0);
  rig.xr.poses.left = LEFT;
  rig.xr.poses.right = RIGHT;
  rig.step(26);
  assert.deepEqual(kinds(rig), ['show']);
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
  assert.deepEqual(kinds(rig), ['show']);
  rig.session.stop();
});

test('卡住的一帧在手势计时里最多算 50 毫秒：取景中一帧 130 毫秒、这一帧取景矩形不成立不取消', t => {
  const rig = connected(t);
  rig.frame();
  rig.xr.poses.left = null;
  rig.wait(130);
  assert.deepEqual(kinds(rig), ['show']);
  rig.xr.poses.left = LEFT;
  rig.step();
  assert.deepEqual(kinds(rig), ['show', 'move']);
  // 一直不成立：照常计满 120 毫秒取消
  rig.xr.poses.left = null;
  rig.step(11);
  assert.deepEqual(kinds(rig), ['show', 'move']);
  rig.step();
  assert.deepEqual(kinds(rig), ['show', 'move', 'hide']);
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

test('角标：显示取景框时用取景的图像、放在站立空间里的四角并显示；移动时只改位置；截图和取消时收起', t => {
  const rig = connected(t);
  rig.frame();
  const poses = cornerPoses(defaultRect());
  rig.corners().forEach((o, i) => {
    assert.deepEqual([o.shown, o.source, o.place && 'space' in o.place && o.place.space], [true, { image: MARK_IMAGES.frame }, 'standing']);
    near(o.place?.mat ?? [], poses[i] ?? []);
  });
  // 右手往右挪 0.1 米
  rig.xr.poses.right = at(0.25, 1.7, -0.4);
  rig.step();
  const moved = frameRect(HEAD, LEFT, at(0.25, 1.7, -0.4));
  assert.ok(moved);
  rig.corners().forEach((o, i) => near(o.place?.mat ?? [], cornerPoses(moved)[i] ?? []));
  assert.deepEqual([rig.events.at(-1), rig.handle.imageWrites.length], [{ kind: 'move', rect: moved }, 2]);
  rig.trigger('left', true);
  rig.step();
  assert.deepEqual([rig.events.at(-1), rig.corners().map(o => o.shown)], [{ kind: 'capture', rect: moved }, [false, false, false, false]]);
  rig.session.stop();
});

test('角标：取景时用设置的颜色，取景和识别期间都用设置的不透明度', t => {
  const { rgba } = markBitmap([18, 52, 86], 0.4);
  assert.deepEqual([[...rgba.subarray(0, 4)], [...rgba.subarray(-4)]], [[18, 52, 86, 102], [0, 0, 0, 0]]);
  const rig = new Rig(t);
  rig.framing = { ...rig.framing, markColor: [18, 52, 86], markOpacity: 0.4 };
  rig.session.start();
  assert.deepEqual([rig.handle.images.get(MARK_IMAGES.frame), rig.handle.images.get(MARK_IMAGES.busy)], [markBitmap([18, 52, 86], 0.4), markBitmap(BUSY_COLOR, 0.4)]);
  rig.session.stop();
});

test('角标：识别期间用强调色的图像显示在截图矩形上，识别结束时收起；相同的矩形不重复写入', t => {
  const rig = connected(t);
  const rect = defaultRect();
  rig.session.busy(rect);
  rig.corners().forEach((o, i) => {
    assert.deepEqual([o.shown, o.source], [true, { image: MARK_IMAGES.busy }]);
    near(o.place?.mat ?? [], cornerPoses(rect)[i] ?? []);
  });
  const writes = rig.handle.layerWrites.length;
  rig.session.busy(rect);
  rig.session.busy(null);
  rig.session.busy(null);
  assert.deepEqual([rig.corners().map(o => o.shown), rig.handle.layerWrites.length], [[false, false, false, false], writes + 1]);
  rig.session.stop();
});

test('角标：取景优先于识别，取景期间识别开始或结束均不改动角标；取消取景时若仍在识别，显示在识别的矩形上', t => {
  const rig = connected(t);
  const old = frameRect(HEAD, LEFT, at(0.25, 1.7, -0.4)) ?? assert.fail();
  const look = (): unknown => {
    const [corner] = rig.corners();
    return [corner?.shown, corner?.source, corner?.place?.mat];
  };
  const framed = [true, { image: MARK_IMAGES.frame }, cornerPoses(defaultRect())[0]];
  rig.session.busy(old);
  rig.frame();
  assert.deepEqual(look(), framed);
  const writes = rig.handle.layerWrites.length;
  rig.session.busy(null);
  rig.session.busy(old);
  assert.deepEqual([look(), rig.handle.layerWrites.length], [framed, writes]);
  rig.grip('left', false);
  rig.step(20);
  assert.deepEqual([kinds(rig), look()], [['show', 'hide'], [true, { image: MARK_IMAGES.busy }, cornerPoses(old)[0]]]);
  rig.session.stop();
});

// ---------- 取图 ----------

// 取图的环境：假的眼睛图像、由测试触发到期的计时；眼睛在原点朝 -Z 看(左眼在左边 6 厘米)，图像 200 × 200，矩形在正前方 0.5 米
function grabbing() {
  const eyes = new FakeEyes();
  eyes.eyeToHead[0] = at(-0.06, 0, 0);
  const rect: Rect = { center: [0, 0, -0.5], right: [1, 0, 0], up: [0, 1, 0], normal: [0, 0, 1], width: 0.4, height: 0.2 };
  const g = {
    eyes, rect,
    logs: [] as string[],
    head: IDENTITY as Mat34 | null,
    timers: [] as { ms: number; run(): void; cancelled: boolean }[],
    abort: new AbortController(),
    view: { head: IDENTITY, pose: IDENTITY, frustum: { left: -1, right: 1, top: -1, bottom: 1 }, width: 200, height: 200 },
    run: (): Promise<GrabResult> => grab({
      eye: (eye, box) => eyes.read(eye, box),
      head: () => g.head,
      after: (ms, run) => {
        const timer = { ms, run, cancelled: false };
        g.timers.push(timer);
        return () => { timer.cancelled = true; };
      },
      log: text => { g.logs.push(text); },
    }, 1, rect, g.abort.signal),
    // 了解两只眼的读回已经请求、还没有结果时执行 change，之后取图继续进行
    async afterProbe(change: () => void): Promise<GrabResult> {
      eyes.held = true;
      const result = g.run();
      change();
      eyes.held = false;
      eyes.flush();
      return result;
    },
    reads: (eye?: XrEye) => eyes.asks.filter(a => a.box !== PROBE && (eye === undefined || a.eye === eye)),
  };
  return g;
}

const ROUND = 2 + 2 * STRIPS;   // 一轮请求的读回：两只眼的整块，各 STRIPS 行

test('取图：先各读两只眼的一个像素，再按最新的头显姿态算裁剪区域，同一时刻请求两只眼的整块和各 8 行；各行和整块相同时返回主眼的像素和同一帧的另一只眼', async () => {
  const g = grabbing();
  g.eyes.held = true;
  const result = g.run();
  assert.deepEqual(g.eyes.asks, [{ eye: 1, box: PROBE }, { eye: 0, box: PROBE }]);
  await settle();
  assert.equal(g.eyes.asks.length, 2);
  g.eyes.flush();
  await settle();
  const box = cropBox(g.view, g.rect);
  assert.deepEqual(box, { left: 52, top: 72, right: 148, bottom: 128 });
  const other = pairBox(g.view, { ...g.view, pose: at(-0.06, 0, 0) }, box ?? assert.fail());
  assert.ok(box && other);
  assert.deepEqual(stripsOf(box).map(s => [s.left, s.top, s.right, s.bottom]), [75, 82, 89, 96, 103, 110, 117, 124].map(y => [52, y, 148, y + 1]));
  assert.deepEqual(stripsOf({ left: 0, top: 4, right: 9, bottom: 7 }).map(s => s.top), [4, 5, 6]);
  assert.deepEqual(g.reads(), [
    { eye: 1, box }, { eye: 0, box: other }, ...stripsOf(box).map(row => ({ eye: 1, box: row })), ...stripsOf(other).map(row => ({ eye: 0, box: row })),
  ]);
  g.eyes.flush();
  const done = await result;
  if (done.kind !== 'done' || !done.pair) assert.fail('没有取得另一只眼');
  assert.deepEqual([done.box, done.view, done.bitmap.width, done.bitmap.height], [box, g.view, 96, 56]);
  // 像素是图像里那一块：红是 x、绿是 y
  const full = testImage(200, 200);
  assert.deepEqual([...done.bitmap.rgba.subarray(0, 4)], [52, 72, 0, 255]);
  assert.deepEqual([...done.bitmap.rgba.subarray(done.bitmap.rgba.length - 4)], [147, 127, 0, 255]);
  assert.deepEqual([...done.bitmap.rgba.subarray(96 * 4, 96 * 4 + 4)], [...full.rgba.subarray((73 * 200 + 52) * 4, (73 * 200 + 52) * 4 + 4)]);
  assert.deepEqual([done.pair.box, done.pair.view.pose, done.pair.bitmap.width], [other, at(-0.06, 0, 0), other.right - other.left]);
  assert.deepEqual([g.logs, g.eyes.asks.length], [['eye image read in 1 round, both eyes are from the same frame'], 2 + ROUND]);
});

test('取图：换算用读回时的头显姿态和运行时给的视锥、眼睛相对头显的变换', async () => {
  const g = grabbing();
  // 请求时头显在原点，读回那一帧头显已经往上挪了 1 厘米
  g.eyes.head = at(0, 0.01, 0);
  g.eyes.frustums[1] = { left: -0.9, right: 1.1, top: -1.2, bottom: 1 };
  const done = await g.run();
  if (done.kind !== 'done') assert.fail('取图没有完成');
  near(done.view.head, at(0, 0.01, 0));
  near(done.view.pose, at(0, 0.01, 0));
  assert.deepEqual(done.view.frustum, { left: -0.9, right: 1.1, top: -1.2, bottom: 1 });
});

test('取图：SteamVR 给不出主眼的图像时每 200 毫秒再了解一次，第 2 次取到时继续', async () => {
  const g = grabbing();
  g.eyes.unready = 2;
  assert.deepEqual([GRAB_RETRY_MS, GRAB_TRIES], [200, 10]);
  const result = g.run();
  await settle();
  // 未到重试时间不再请求
  assert.deepEqual([g.eyes.asks.length, g.timers.map(t => t.ms)], [2, [200]]);
  g.timers[0]?.run();
  assert.equal((await result).kind, 'done');
  assert.deepEqual([g.eyes.asks.length, g.timers.length], [4 + ROUND, 1]);
});

test('取图：连续 10 次了解不到主眼的图像视为取图失败(image)', async () => {
  const g = grabbing();
  g.eyes.closedEyes = [1];
  const result = g.run();
  for (let i = 0; i < 9; i++) {
    await settle();
    g.timers[i]?.run();
  }
  assert.deepEqual(await result, { kind: 'failed', fault: 'image', detail: 'no eye image after 10 tries' });
  assert.deepEqual([g.eyes.asks.length, g.timers.length], [20, 9]);
});

test('取图：头显姿态无效或取景矩形超出图像时视为取图失败(view)，不请求读回', async () => {
  const blind = grabbing();
  blind.head = null;
  assert.deepEqual(await blind.run(), { kind: 'failed', fault: 'view', detail: 'head pose is not valid' });
  assert.deepEqual(blind.reads(), []);
  // 头显朝后看
  const away = grabbing();
  away.head = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0];
  assert.deepEqual(await away.run(), { kind: 'failed', fault: 'view', detail: 'frame is outside the 200x200 eye image' });
  assert.deepEqual(away.reads(), []);
});

test('取图：主眼的那一块读不回时视为取图失败(image)；读回的那一帧头显姿态无效时视为取景失败(view)，原因各自写明', async () => {
  const g = grabbing();
  assert.deepEqual(await g.afterProbe(() => { g.eyes.closedEyes = [1]; }), { kind: 'failed', fault: 'image', detail: 'the eye image was not read back' });
  const lost = grabbing();
  assert.deepEqual(await lost.afterProbe(() => { lost.eyes.head = null; }), { kind: 'failed', fault: 'view', detail: 'head pose was not valid when the eye image was taken' });
  assert.deepEqual([g.logs, lost.logs], [[], []]);
});

test('取图：一轮读回期间画面更新时重新读取；始终无法取得同一帧时仅返回主眼的图像', async () => {
  // 每轮依次读取主眼的整块、另一只眼的整块、主眼的各行、另一只眼的各行：前 updates 轮在第 at 次读取之前换一帧
  for (const [updates, at] of [[2, 2], [2, 3], [2, 2 + STRIPS], [2, 3 + STRIPS], [2, ROUND], [Infinity, 3]] as const) {
    const g = grabbing();
    let reads = 0;
    g.eyes.onRead = () => {
      if (g.eyes.asks.at(-1)?.box === PROBE) return;
      reads++;
      if ((reads - 1) % ROUND === at - 1 && Math.ceil(reads / ROUND) <= updates) {
        const next = testImage(200, 200);
        next.rgba.fill(reads, 0, next.rgba.length);
        g.eyes.image = next;
      }
    };
    const result = await g.run();
    if (result.kind !== 'done') assert.fail('取图没有完成');
    assert.deepEqual([reads, result.pair !== null], updates === 2 ? [3 * ROUND, true] : [PAIR_TRIES * ROUND, false], `第 ${at} 次读取之前换帧`);
    assert.deepEqual(g.logs, [updates === 2 ? 'eye image read in 3 rounds, both eyes are from the same frame' : 'eye image read in 4 rounds, no image of the other eye from the same frame']);
  }
});

test('取图：给不出另一只眼的图像时只读主眼、仅返回主眼的图像', async () => {
  const g = grabbing();
  g.eyes.closedEyes = [0];
  const done = await g.run();
  assert.deepEqual([done.kind, done.kind === 'done' && done.pair, g.reads(0)], ['done', null, []]);
});

test('取图：重新读取时头显姿态无效，采用第一轮读到的主眼图像', async () => {
  const g = grabbing();
  let reads = 0;
  g.eyes.onRead = () => {
    if (g.eyes.asks.at(-1)?.box === PROBE || ++reads !== 3) return;
    g.eyes.image = { ...testImage(200, 200), rgba: new Uint8Array(200 * 200 * 4) };
    g.head = null;
  };
  const kept = await g.run();
  assert.deepEqual([kept.kind, kept.kind === 'done' && kept.pair, kept.kind === 'done' && [...kept.bitmap.rgba.subarray(0, 4)]], ['done', null, [52, 72, 0, 255]]);
});

test('取图：读回抛出的错误交给调用方', async () => {
  const g = grabbing();
  g.eyes.onRead = () => { if (g.eyes.asks.length > 2) throw new Error('坏了'); };
  await assert.rejects(g.run(), { message: '坏了' });
});

test('取图：中止时立即以中止的原因失败；之后回来的读回不用、不再请求，等待重试的计时取消', async () => {
  const replaced = new Error('capture replaced');
  // 分别在了解两只眼期间、读取一轮期间中止
  for (const asks of [2, 2 + ROUND]) {
    const g = grabbing();
    g.eyes.held = true;
    const result = g.run();
    if (asks > 2) g.eyes.flush();
    await settle();
    g.abort.abort(replaced);
    await assert.rejects(result, replaced);
    g.eyes.flush();
    await settle();
    assert.deepEqual([g.eyes.asks.length, g.logs], [asks, []]);
  }
  const waiting = grabbing();
  waiting.eyes.unready = 2;
  const result = waiting.run();
  await settle();
  waiting.abort.abort(replaced);
  await assert.rejects(result, replaced);
  assert.deepEqual([waiting.timers.map(t => t.cancelled), waiting.eyes.asks.length], [[true], 2]);
});

// ---------- 动作的声明 ----------

interface ActionManifest {
  default_bindings: { controller_type: string; binding_url: string }[];
  actions: { name: string; requirement: string; type: string }[];
  action_sets: { name: string; usage: string }[];
  localization: Record<string, string>[];
}
interface Bindings {
  controller_type: string;
  bindings: Record<string, { sources: { path: string; mode: string; parameters?: Record<string, string>; inputs: Record<string, { output: string }> }[] }>;
}

test('动作清单：动作集和各动作的名称与源码中的常量一致，各语言的名称均已填写；不带应用清单', () => {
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
  assert.equal(fs.existsSync(path.join(DIR, 'vr', 'manifest.vrmanifest')), false);
});

test('动作的声明能被运行时合成：没有警告，两个动作集和四种手柄的绑定都收下', () => {
  const fragment = readFragment(APP, DIR);
  assert.ok(fragment);
  const merged = mergeActions([fragment], 'yanuo.foxpanel');
  assert.deepEqual(merged.warnings, []);
  assert.deepEqual([...merged.sets], [[ACTION_SET, APP], [MOVE_SET, APP]]);
  assert.deepEqual(merged.actions.get(APP)?.map(a => a.name), [ACTION_FRAME, ACTION_SQUEEZE, ACTION_SHOOT, ACTION_STICK]);
  assert.deepEqual(Object.keys(merged.bindings).sort(), ['knuckles', 'oculus_touch', 'pico_controller', 'vive_controller']);
});

test('各份绑定：两只手的握把 → frame、扳机 → shoot，报力度的手柄另有握把的力度 → squeeze，有摇杆的手柄另有摇杆 → stick', () => {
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
    assert.deepEqual([b.controller_type, Object.keys(b.bindings)], [controller_type, sticks[controller_type] ? [ACTION_SET, MOVE_SET] : [ACTION_SET]]);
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

// ---------- 译文的悬浮层 ----------

const BLOCKS: Block[] = [{ x: 10, y: 20, width: 300, height: 40, line: 30, text: '你好', align: 'left', bg: '#000000', fg: '#ffffff' }];
const QUAD = { pose: at(0, 1.6, -1.5), meters: 1.2, head: HEAD };
const PAGE = { width: 1280, height: 720 };

// 一个译文的悬浮层；时钟手动走，运行时报出的重画请求由测试给
function layerRig() {
  const r = {
    now: 0,
    logs: [] as string[],
    feeds: [] as FakeFeed[],
    opened: [] as { width: number; height: number }[],
    sent: [] as Sheet[],
    writes: [] as XrLayer[][],
    state: null as XrLayerState | null,
    display: readSettings({}, 'zh-Hans').display,
    layer: null as unknown as Layer,
    get feed(): FakeFeed {
      return r.feeds.at(-1) ?? assert.fail('译文页没开');
    },
    // 写着的悬浮层；没有时为 null
    get overlay(): XrLayer | null {
      return r.writes.at(-1)?.[0] ?? null;
    },
    get visible(): boolean {
      return r.overlay?.shown === true;
    },
    get rev(): number {
      return r.sent.at(-1)?.rev ?? assert.fail('没发过内容');
    },
    // 运行时报出纹理里是第 request 次重画请求的画面(默认为最近一次)，之后一帧
    arrive(request = r.feed.requests.at(-1) ?? assert.fail('未请求重画')): void {
      r.state = { width: 640, height: 360, span: 1, shown: false, repaint: request };
      r.layer.tick();
    },
    // 译文页回执最近一版
    ack(size = PAGE): void {
      r.layer.drawn({ rev: r.rev, ...size });
    },
    // 时间走 ms 毫秒，之后一帧
    after(ms: number): void {
      r.now += ms;
      r.layer.tick();
    },
    // 开页、画一版、回执、重画的一帧进入纹理：译文显示出来
    present(): void {
      r.layer.open(QUAD, PAGE);
      r.layer.draw(BLOCKS);
      r.ack();
      r.arrive();
    },
  };
  r.layer = new Layer({
    now: () => r.now,
    log: (text, level) => { r.logs.push(level ? `${level}: ${text}` : text); },
    key: 'result',
    entry: 'canvas.js',
    open: size => {
      r.opened.push(size);
      const feed = new FakeFeed();
      r.feeds.push(feed);
      return feed;
    },
    send: sheet => { r.sent.push(sheet); },
    display: () => r.display,
    set: layers => { r.writes.push(structuredClone(layers)); },
    state: () => r.state,
  });
  return r;
}

test('译文：首次截图时打开译文页、写一个隐藏且待命的悬浮层(来源是本组件的画布页面)，之后仅调整页面宽高；不收页面的帧', () => {
  const r = layerRig();
  assert.deepEqual([RESULT_SORT, SHEET_FPS, r.overlay, r.opened], [5, 10, null, []]);
  r.layer.open(QUAD, PAGE);
  assert.deepEqual(r.overlay, {
    key: 'result', name: 'FoxPanel translation', source: { canvas: 'canvas.js' }, place: { space: 'standing', mat: QUAD.pose }, meters: 1.2, sort: RESULT_SORT, shown: false, standby: true,
  });
  assert.deepEqual([r.opened, r.feed.sizes, r.feed.framed], [[PAGE], [], false]);
  r.layer.open({ pose: at(1, 1, -2), meters: 0.8, head: HEAD }, { width: 640, height: 1280 });
  assert.deepEqual([r.opened.length, r.feed.sizes, r.overlay?.place, r.overlay?.meters], [1, [[640, 1280]], { space: 'standing', mat: at(1, 1, -2) }, 0.8]);
});

test('译文：跟随视线时相对头显放在视野正中，离头显的距离和宽度一样', () => {
  const r = layerRig();
  r.display = { ...r.display, pin: 'head' };
  // 头显在 (0.2, 1.6, 0.5)、向左转了 90°(朝 -X 看)；译文平面在它前方 1.2 米、偏下 0.9 米处，离它 1.5 米
  const head: Mat34 = [0, 0, 1, 0.2, 0, 1, 0, 1.6, -1, 0, 0, 0.5];
  r.layer.open({ pose: [0, 0, 1, -1, 0, 1, 0, 0.7, -1, 0, 0, 0.5], meters: 0.9, head }, PAGE);
  const place = r.overlay?.place;
  assert.ok(place && 'device' in place);
  assert.deepEqual([place.device, r.overlay?.meters], ['head', 0.9]);
  near(place.mat, at(0, 0, -1.5));
});

test('译文：底色不透明度随每一版内容发送给译文页，重新发送时同样包含', () => {
  const r = layerRig();
  r.display = { ...r.display, backdrop: 0.3 };
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.layer.send();
  assert.deepEqual(r.sent.map(s => s.backdrop), [0.3, 0.3]);
});

test('译文：live 表示悬浮层正在显示且译文页已打开；取景、清空、断开或页面被宿主回收后为 false', () => {
  const r = layerRig();
  assert.equal(r.layer.live, false);
  r.present();
  assert.equal(r.layer.live, true);
  r.layer.show(false);
  assert.equal(r.layer.live, false);
  r.layer.show(true);
  assert.equal(r.layer.live, true);
  r.layer.clear();
  assert.equal(r.layer.live, false);
  // 页面被回收：悬浮层保留最后的画面，但无法绘制新内容
  r.present();
  r.feed.tell('gone', 'taken over');
  assert.deepEqual([r.visible, r.overlay?.standby, r.layer.live], [true, false, false]);
  r.present();
  assert.equal(r.layer.live, true);
  r.layer.detach();
  assert.deepEqual([r.layer.live, r.writes.at(-1)], [false, []]);
});

test('译文：内容发送给译文页并保持绘制，收到回执时请求重画一帧；运行时报出这次请求的画面后才显示，页面随即停画', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  assert.deepEqual([r.sent, r.feed.painting, r.feed.requests], [[{ rev: 1, ...PAGE, backdrop: 1, blocks: BLOCKS }], [], []]);
  r.after(1000);
  assert.equal(r.visible, false);
  r.ack();
  const [request = 0] = r.feed.requests;
  assert.equal(r.feed.requests.length, 1);
  // 纹理里仍是请求之前的画面：页面的大小相同、经过多久都不显示
  r.arrive(request - 1);
  r.after(FRAME_MS - 1);
  assert.deepEqual([r.visible, r.feed.painting], [false, []]);
  r.arrive(request);
  assert.deepEqual([r.visible, r.feed.painting, r.logs], [true, [false], []]);
});

test('译文：显示后发送新内容时恢复绘制，期间保持显示原有画面；新的一版进入纹理后再次停画', () => {
  const r = layerRig();
  r.present();
  assert.deepEqual([r.visible, r.feed.painting], [true, [false]]);
  r.layer.draw([...BLOCKS, ...BLOCKS]);
  assert.deepEqual([r.feed.painting, r.rev, r.visible], [[false, true], 2, true]);
  // 纹理里仍是上一版的画面
  r.after(10);
  r.ack();
  r.after(10);
  assert.deepEqual([r.feed.requests.length, r.feed.painting, r.visible], [2, [false, true], true]);
  r.arrive();
  assert.deepEqual([r.feed.painting, r.visible], [[false, true, false], true]);
});

test('译文：同一版本的回执再次到达时不再请求重画', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.ack();
  r.ack();
  r.arrive();
  r.ack();
  assert.deepEqual([r.feed.requests.length, r.feed.painting], [1, [false]]);
});

test('译文：回执到达 2 秒后运行时仍未报出重画的画面，记一行错误并停画；迟到的画面仍显示', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.now = 100;
  r.ack();
  r.after(FRAME_MS - 1);
  assert.deepEqual([FRAME_MS, r.logs, r.visible], [2000, [], false]);
  r.after(1);
  const line = 'error: the translation page drew revision 1 but no frame of it reached the layer in 2000 ms';
  assert.deepEqual([r.logs, r.feed.painting, r.visible], [[line], [false], false]);
  r.after(FRAME_MS);
  assert.deepEqual(r.logs, [line]);
  r.arrive();
  assert.deepEqual([r.logs.length, r.feed.painting, r.visible], [1, [false], true]);
});

test('译文：回执中的页面宽高与预期各相差 4 像素以内视为一致，超出则不一致', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.ack({ width: PAGE.width - SIZE_SLACK - 1, height: PAGE.height });
  r.ack({ width: PAGE.width, height: PAGE.height + SIZE_SLACK + 1 });
  assert.deepEqual([SIZE_SLACK, r.feed.requests], [4, []]);
  r.ack({ width: PAGE.width - 1, height: PAGE.height + SIZE_SLACK });
  assert.equal(r.feed.requests.length, 1);
  r.arrive();
  assert.equal(r.visible, true);
});

test('译文：页面宽高未变化时，下一次截图无需等待宿主报告尺寸，依据回执显示；上一次的画面不算', () => {
  const r = layerRig();
  r.present();
  r.layer.clear();
  assert.deepEqual([r.visible, r.sent.at(-1)], [false, { rev: 2, ...PAGE, backdrop: 1, blocks: [] }]);
  r.layer.open(QUAD, PAGE);
  assert.deepEqual([r.opened.length, r.feed.sizes], [1, [[PAGE.width, PAGE.height]]]);
  r.layer.draw(BLOCKS);
  r.ack();
  // 纹理大小相同，仍是上一次截图的画面
  r.after(1000);
  assert.equal(r.visible, false);
  r.arrive();
  assert.equal(r.visible, true);
});

test('译文：清空后的版本绘制完成也不显示；下一次截图的首个版本需要其自身的回执', () => {
  const r = layerRig();
  r.present();
  r.layer.clear();
  r.ack();
  r.arrive();
  assert.equal(r.visible, false);
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.after(1000);
  assert.equal(r.visible, false);
  r.ack();
  r.arrive();
  assert.equal(r.visible, true);
  // 清空后的版本在下一次截图的译文页就位之后才绘制完成
  r.layer.clear();
  r.layer.open(QUAD, PAGE);
  r.ack();
  r.arrive();
  r.layer.draw(BLOCKS);
  r.after(10);
  assert.equal(r.visible, false);
  r.ack();
  r.arrive();
  assert.equal(r.visible, true);
});

test('译文：不是最近一版的回执、宽高不对的回执不算', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.layer.drawn({ rev: r.rev - 1, ...PAGE });
  r.layer.drawn({ rev: r.rev, width: 640, height: 1280 });
  r.after(1000);
  assert.deepEqual([r.visible, r.feed.requests], [false, []]);
});

test('译文：3 秒没有匹配的回执记一行错误并停画，页面加载期间不计时；迟到的回执仍接受', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.feed.state = 'loading';
  r.layer.draw(BLOCKS);
  r.after(ACK_MS + 500);
  assert.deepEqual(r.logs, []);
  r.feed.state = 'ready';
  r.layer.drawn({ rev: r.rev, width: 1000, height: 700 });
  r.after(ACK_MS - 1);
  assert.deepEqual([r.logs, r.feed.painting], [[], []]);
  r.after(1);
  assert.deepEqual([ACK_MS, r.logs, r.feed.painting], [3000, ['error: the translation page did not draw revision 1 at 1280x720 in 3000 ms, it drew at 1000x700'], [false]]);
  r.after(0);
  assert.equal(r.logs.length, 1);
  // 迟到的回执：恢复绘制并请求重画
  r.ack();
  assert.deepEqual([r.feed.painting, r.feed.requests.length], [[false, true], 1]);
  r.arrive();
  assert.deepEqual([r.visible, r.logs.length], [true, 1]);
});

test('译文：页面重新加载后等待超时，日志不带重新加载之前的宽高', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  r.layer.drawn({ rev: r.rev, width: 1000, height: 700 });
  r.layer.send();
  r.after(ACK_MS);
  assert.deepEqual(r.logs, ['error: the translation page did not draw revision 1 at 1280x720 in 3000 ms']);
});

test('译文：页面无法打开或被宿主回收时记录一行日志、释放把手，下一次截图时打开新页面', () => {
  const r = layerRig();
  r.layer.open(QUAD, PAGE);
  r.layer.draw(BLOCKS);
  const first = r.feed;
  first.tell('failed', 'no such entry');
  assert.deepEqual([r.logs, first.closed, r.overlay?.standby], [['error: the translation page cannot open: no such entry'], true, false]);
  // 把手释放后：本次内容不发送，忽略其状态，到达时限也不记录错误
  r.layer.draw(BLOCKS);
  first.tell('gone', 'closed');
  r.after(ACK_MS + FRAME_MS);
  assert.deepEqual([r.sent.length, r.logs.length, first.sizes], [1, 1, []]);
  // 下一次截图开新的页面，照常显示
  r.present();
  assert.deepEqual([r.opened.length, r.feed !== first, r.visible], [2, true, true]);
  // 显示中的页面被宿主回收：保留当前画面，下一次截图时打开新页面
  const second = r.feed;
  second.tell('gone', 'taken over');
  assert.deepEqual([r.logs.at(-1), second.closed, r.visible], ['warn: the translation page is gone: taken over', true, true]);
  r.present();
  assert.deepEqual([r.opened.length, r.feed !== second, r.visible, r.logs.length], [3, true, true, 2]);
});

test('译文：取景时禁止显示，取消取景时恢复显示；清空后隐藏并清空页面', () => {
  const r = layerRig();
  r.present();
  r.layer.show(false);
  assert.equal(r.visible, false);
  r.layer.show(true);
  assert.equal(r.visible, true);
  r.layer.clear();
  assert.deepEqual([r.visible, r.sent.at(-1)?.blocks], [false, []]);
});

test('译文：页面重新加载好时把最近一版再发一次，等它的回执', () => {
  const r = layerRig();
  r.present();
  r.layer.send();
  assert.deepEqual([r.sent.length, r.sent.at(-1), r.feed.painting], [2, { rev: 1, ...PAGE, backdrop: 1, blocks: BLOCKS }, [false, true]]);
  r.ack();
  assert.equal(r.feed.requests.length, 2);
  r.arrive();
  assert.deepEqual([r.visible, r.feed.painting], [true, [false, true, false]]);
});

test('译文：断开时关闭译文页、撤销悬浮层，之后绘制、清空和页面的回执均不生效；下一次截图时重新打开页面', () => {
  const r = layerRig();
  r.present();
  const feed = r.feed;
  r.layer.detach();
  assert.deepEqual([feed.closed, r.writes.at(-1)], [true, []]);
  const [writes, sent] = [r.writes.length, r.sent.length];
  r.after(10);
  r.layer.draw(BLOCKS);
  r.layer.send();
  r.ack();
  r.layer.clear();
  r.layer.detach();
  assert.deepEqual([r.writes.length, r.sent.length, r.opened.length, r.logs], [writes, sent, 1, []]);
  r.present();
  assert.deepEqual([r.opened.length, r.visible, r.feeds.length], [2, true, 2]);
});
