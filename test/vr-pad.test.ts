import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { PadInput, PadKey } from '@konkon-lab/foxpanel-sdk';
import { SLOTS as WHEEL_SLOTS } from '../components/pad-input/src/view.ts';
import { PAD_SLOTS } from '../src/shared/host-protocol.ts';
import { GpuLost } from '../components/_shared/d3d/com.ts';
import { position } from '../components/_shared/openvr/mat.ts';
import { piecePose } from '../components/steamvr/src/geometry.ts';
import { controllerKind, PAD_OFF, padNote, padProgress, padStep, SLOTS, tiltSlot, type PadButtons, type PadEvent, type PadFrame, type PadState, type Side } from '../components/steamvr/src/pad.ts';
import { pieceKey, RING_KEY } from '../components/steamvr/src/pad-view.ts';
import { ringImage } from '../components/steamvr/src/ring.ts';
import { BLOCK, connected, DOT, HEAD, info, KB, LEFT, RIGHT, settingsWith, shown, SOURCE, type Rig } from './vr-helpers.ts';

// ---------- 判断 ----------

test('右摇杆的方向数：显示方、宿主收窄事件、手柄输入面板的轮盘三处一致', () => {
  assert.deepEqual([SLOTS, WHEEL_SLOTS], [PAD_SLOTS, PAD_SLOTS]);
});

const REST: Record<PadKey, boolean> = { trigger: false, grip: false, high: false, low: false, stick: false };
// 按下的键写作「手 键」
const keys = (...held: string[]): PadButtons => {
  const side = (name: Side): Record<PadKey, boolean> => {
    const down = (key: PadKey): boolean => held.includes(`${name} ${key}`);
    return { trigger: down('trigger'), grip: down('grip'), high: down('high'), low: down('low'), stick: down('stick') };
  };
  return { left: side('left'), right: side('right') };
};
const frame = (patch: Partial<PadFrame> = {}): PadFrame => ({ usable: true, enter: false, buttons: { left: REST, right: REST }, tilt: { x: 0, y: 0 }, ...patch });

// 一个事件的写法
function say(e: PadEvent): string {
  switch (e.kind) {
    case 'enter': return 'on';
    case 'leave': return `off ${e.why}`;
    case 'key': return `${e.hand} ${e.key} ${e.down ? 'down' : 'up'}`;
    case 'tilt': return `tilt ${e.slot ?? 'centre'}`;
  }
}

// 从 state 起逐帧计算，一帧 0.1 秒；返回最终状态和发生的事件
function run(state: PadState, frames: readonly PadFrame[]): { state: PadState; notes: string[] } {
  const notes: string[] = [];
  let s = state;
  for (const f of frames) {
    const r = padStep(s, f, 0.1);
    s = r.state;
    notes.push(...r.events.map(say));
  }
  return { state: s, notes };
}
const hold = (n: number): PadFrame[] => Array.from({ length: n }, () => frame({ enter: true }));
// 已进入且所有键均松开的状态
const ON: PadState = run(PAD_OFF, [...hold(4), frame()]).state;

test('进入：左摇杆按满 0.4 秒后进入；未按满即松开不计，再次按下时重新计时', () => {
  assert.deepEqual(run(PAD_OFF, hold(3)).notes, []);
  assert.deepEqual(run(PAD_OFF, hold(4)).notes, ['on']);
  assert.deepEqual(run(PAD_OFF, [...hold(3), frame(), ...hold(3)]).notes, []);
});

test('进入：长按的进度从 0 增至 1，进入后、松开后以及需松开再按时为 0', () => {
  const progress = (frames: readonly PadFrame[]): number => Math.round(padProgress(run(PAD_OFF, frames).state) * 100) / 100;
  assert.deepEqual([progress([]), progress(hold(1)), progress(hold(3)), progress(hold(4)), progress([...hold(2), frame()])], [0, 0.25, 0.75, 0, 0]);
  assert.equal(progress([frame({ enter: true, usable: false }), ...hold(2)]), 0);
});

test('进入：手柄不可用或系统菜单打开时的按下不计，恢复后需松开再按', () => {
  const away = frame({ enter: true, usable: false });
  assert.deepEqual(run(PAD_OFF, [away, ...hold(6)]).notes, []);
  assert.deepEqual(run(PAD_OFF, [away, frame(), ...hold(4)]).notes, ['on']);
});

test('按键：按下和松开各报告一次，按住不重复；同时按下的键分别报告', () => {
  const down = frame({ buttons: keys('left trigger', 'right high') });
  assert.deepEqual(run(ON, [down, down, frame(), down]).notes, [
    'left trigger down', 'right high down', 'left trigger up', 'right high up', 'left trigger down', 'right high down',
  ]);
});

test('按键：进入前已按下的键在松开之前不计，该次松开也不报告', () => {
  const entered = run(PAD_OFF, hold(4)).state;
  const grip = frame({ buttons: keys('left stick', 'right grip') });
  assert.deepEqual(run(entered, [grip, grip]).notes, []);
  assert.deepEqual(run(entered, [grip, frame(), grip]).notes, ['left stick down', 'right grip down']);
});

test('退出：按下左摇杆，松开时退出；进入时仍按住的左摇杆松开不视为退出', () => {
  const entered = run(PAD_OFF, hold(4)).state;
  const stick = frame({ buttons: keys('left stick') });
  const kept = run(entered, [stick, frame()]);
  assert.deepEqual([kept.notes, kept.state.on], [[], true]);
  const left = run(kept.state, [stick, stick, frame()]);
  assert.deepEqual([left.notes, left.state], [['left stick down', 'left stick up', 'off stick'], PAD_OFF]);
  // 右摇杆按下不退出
  assert.equal(run(ON, [frame({ buttons: keys('right stick') }), frame()]).state.on, true);
});

test('退出：手柄不可用或系统菜单打开时立即退出，仍按住的进入键需松开再按', () => {
  const lost = run(ON, [frame({ usable: false })]);
  assert.deepEqual([lost.notes, lost.state.on], [['off lost'], false]);
  assert.deepEqual(run(lost.state, hold(6)).notes, []);
});

test('右摇杆的方向：共八个，0 为正上方，按顺时针编号；偏离达到 0.6 视为推动，小于 0.35 视为回中', () => {
  const at = (turn: number, r = 1): { x: number; y: number } => ({ x: r * Math.sin(turn * 2 * Math.PI), y: r * Math.cos(turn * 2 * Math.PI) });
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => tiltSlot(null, at(i / 8))), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([tiltSlot(null, at(0.97)), tiltSlot(null, at(0.03))], [0, 0]);
  assert.deepEqual([tiltSlot(null, at(0, 0.5)), tiltSlot(0, at(0, 0.5)), tiltSlot(0, at(0, 0.3))], [null, 0, null]);
});

test('右摇杆：推向一侧、方向变化、回中时各报告一次；进入前已推动的摇杆在回中之前不计', () => {
  const up = frame({ tilt: { x: 0, y: 1 } });
  const right = frame({ tilt: { x: 1, y: 0 } });
  assert.deepEqual(run(ON, [up, up, right, frame()]).notes, ['tilt 0', 'tilt 2', 'tilt centre']);
  const entered = run(PAD_OFF, hold(4)).state;
  assert.deepEqual(run(entered, [up, right, frame(), up]).notes, ['tilt 0']);
});

test('日志：仅记录进入和退出，不记录按键和摇杆方向', () => {
  const events: PadEvent[] = [{ kind: 'enter' }, { kind: 'key', hand: 'left', key: 'trigger', down: true }, { kind: 'tilt', slot: 3 }, { kind: 'leave', why: 'stick' }];
  assert.deepEqual(events.map(padNote), ['pad: on', null, null, 'pad: off (stick)']);
});

test('进度圆环：自正上方起顺时针填充，已完成的部分为蓝色，未完成的部分为半透明深灰；圆环以外和中央透明', () => {
  const size = 96;
  const pixel = (image: { rgba: Uint8Array }, x: number, y: number): number[] => [...image.rgba.slice((y * size + x) * 4, (y * size + x) * 4 + 4)];
  const half = ringImage(0.5, size);
  const top = pixel(half, 51, 8);      // 正上方偏右：已完成
  const left = pixel(half, 8, 48);     // 左侧：未完成
  assert.deepEqual([top.slice(0, 3), top[3]], [[22, 129, 220], 255]);
  assert.deepEqual([left.slice(0, 3), left[3]], [[20, 24, 30], 178]);
  assert.deepEqual([pixel(half, 48, 48)[3], pixel(half, 0, 0)[3]], [0, 0]);
  assert.deepEqual(pixel(ringImage(0, size), 51, 8).slice(0, 3), [20, 24, 30]);
});

test('手柄的种类：按 SteamVR 提供的模型名分为 Touch、Index、Vive 和其他', () => {
  const kinds = ['oculus_quest2_controller_left', 'meta_quest_3_controller_right', 'valve_controller_knu_1_0_left', '{indexcontroller}valve_controller_knu_1_0_right',
    'vr_controller_vive_1_5', 'windows_mixed_reality_controller_left', ''].map(controllerKind);
  assert.deepEqual(kinds, ['touch', 'touch', 'index', 'index', 'vive', 'other', 'other']);
});

// ---------- 会话中的手柄输入 ----------

const ENTER = '/actions/main/in/PadEnter';
const pad = (key: string): string => `/actions/pad/in/${key}`;
const notes = (rig: Rig): string[] => rig.logs.filter(line => line.startsWith('pad: '));
// 手柄输入面板：800 × 400，切分为四块
const PAD = info('a.pad', {
  width: 800, height: 400,
  pieces: [
    { rect: [200, 320, 400, 80], anchor: 'head', at: [0, -0.2, -0.6], meters: 0.3 },
    { rect: [0, 0, 200, 300], anchor: 'left', at: [0.02, 0.08, 0], meters: 0.08 },
    { rect: [600, 0, 200, 300], anchor: 'right', at: [-0.02, 0.08, 0], meters: 0.08 },
    { rect: [250, 0, 300, 300], anchor: 'right', at: [-0.12, 0.08, 0], meters: 0.12 },
  ],
});

// 长按左摇杆进入后松开；一帧 10 毫秒
function enter(rig: Rig): void {
  rig.vr.press(ENTER, SOURCE.left, true);
  rig.frame(41);
  rig.vr.press(ENTER, SOURCE.left, false);
  rig.frame();
}
// 按下左摇杆后松开，退出手柄输入
function leave(rig: Rig): void {
  rig.vr.press(pad('StickPress'), SOURCE.left, true);
  rig.frame();
  rig.vr.press(pad('StickPress'), SOURCE.left, false);
  rig.frame();
}
const padShown = (t: TestContext): Rig => shown(t, { list: [KB], pad: PAD });
// 手柄输入面板的页面收到的手柄输入
const padInputs = (rig: Rig): PadInput[] => rig.page('a.pad').inputs.flatMap(e => (e.kind === 'pad' ? [e.pad] : []));
// 各块的悬浮窗口
const pieces = (rig: Rig) => PAD.pieces.map((_, i) => rig.vr.find(pieceKey(PAD.id, i)));

test('会话：没有手柄输入面板时长按左摇杆无响应，不获取动作句柄、不打开页面、不创建悬浮窗口；面板出现后获取句柄', t => {
  const rig = connected(t);
  const asked = (): boolean => rig.args('handle').some(a => String(a[1]).startsWith('/actions/pad') || a[1] === ENTER);
  rig.vr.press(ENTER, SOURCE.left, true);
  rig.frame(100);
  assert.deepEqual([notes(rig), asked(), rig.opened.includes('a.pad'), rig.vr.find(RING_KEY)], [[], false, false, undefined]);
  rig.padPanel = PAD;
  rig.frame();
  assert.deepEqual([asked(), rig.opened.includes('a.pad')], [true, true]);
  rig.session.stop();
});

test('会话：进入后持续以最高优先级激活手柄输入的动作集(与 blockInput 无关)，两只手柄各振动一次', t => {
  const rig = shown(t, { list: [KB], pad: PAD, settings: settingsWith({ blockInput: false }) });
  const main = rig.vr.id('set', '/actions/main');
  const typing = rig.vr.id('set', '/actions/pad');
  rig.frame();
  assert.deepEqual(rig.args('activate').at(-1), [{ set: main, priority: 0 }]);
  enter(rig);
  assert.deepEqual(notes(rig), ['pad: on']);
  rig.frame(5);
  assert.deepEqual(rig.args('activate').slice(-5), Array.from({ length: 5 }, () => [{ set: typing, priority: BLOCK }]));
  const haptic = rig.vr.id('action', '/actions/pad/out/Haptic');
  assert.deepEqual(rig.args('pulse').map(a => [a[0], a[1]]), [[haptic, rig.vr.id('source', SOURCE.left)], [haptic, rig.vr.id('source', SOURCE.right)]]);
  rig.session.stop();
});

test('会话：进入期间射线和总开关键停用；按键和右摇杆交给手柄输入面板的页面，左摇杆不转交，均不写入日志', t => {
  const rig = padShown(t);
  rig.aim('right', 'a.kb', 700, 350);
  rig.frame(2);
  assert.equal(rig.dot('right').visible, true);
  enter(rig);
  rig.frame();
  assert.deepEqual([rig.page().events.at(-1), rig.dot('right').visible], ['leave', false]);
  rig.page().events.length = 0;
  rig.tap('toggle');
  rig.tap('click', 'right');
  assert.deepEqual([rig.page().events, rig.panel().visible], [[], true]);
  for (const [key, side] of [['Trigger', 'left'], ['ButtonLow', 'right'], ['StickPress', 'right']] as const) {
    rig.vr.press(pad(key), SOURCE[side], true);
    rig.frame();
    rig.vr.press(pad(key), SOURCE[side], false);
    rig.frame();
  }
  rig.vr.tilt(pad('Stick'), SOURCE.right, { x: 0, y: -1 });
  rig.frame();
  rig.vr.tilt(pad('Stick'), SOURCE.right, { x: 0, y: 0 });
  rig.frame();
  assert.deepEqual(padInputs(rig), [
    { kind: 'key', hand: 'left', key: 'trigger', down: true }, { kind: 'key', hand: 'left', key: 'trigger', down: false },
    { kind: 'key', hand: 'right', key: 'low', down: true }, { kind: 'key', hand: 'right', key: 'low', down: false },
    { kind: 'key', hand: 'right', key: 'stick', down: true }, { kind: 'key', hand: 'right', key: 'stick', down: false },
    { kind: 'tilt', slot: 4 }, { kind: 'tilt', slot: null },
  ]);
  assert.deepEqual(notes(rig), ['pad: on']);
  rig.session.stop();
});

test('会话：按下左摇杆后退出，恢复主动作集和射线；页面不接收左摇杆', t => {
  const rig = padShown(t);
  enter(rig);
  leave(rig);
  rig.frame();
  assert.deepEqual([notes(rig), padInputs(rig)], [['pad: on', 'pad: off (stick)'], []]);
  assert.deepEqual(rig.args('activate').at(-1), [{ set: rig.vr.id('set', '/actions/main'), priority: 0 }]);
  rig.aim('right', 'a.kb', 700, 350);
  rig.frame(2);
  assert.equal(rig.vr.find(DOT.right)?.visible, true);
  rig.session.stop();
});

test('会话：系统菜单打开或一只手柄不可用时退出；重新连接后处于未进入状态', t => {
  const rig = padShown(t);
  enter(rig);
  rig.vr.menu = true;
  rig.frame();
  rig.vr.menu = false;
  rig.frame();
  enter(rig);
  rig.hand('left', null);
  rig.frame();
  rig.hand('left', LEFT);
  rig.frame();
  assert.deepEqual(notes(rig), ['pad: on', 'pad: off (lost)', 'pad: on', 'pad: off (lost)']);
  enter(rig);
  rig.session.stop();
  rig.session.start();
  rig.frame(2);
  assert.deepEqual(rig.args('activate').at(-1), [{ set: rig.vr.id('set', '/actions/main'), priority: 0 }]);
  rig.session.stop();
});

// ---------- 手柄输入面板的显示 ----------

test('显示：连接后打开页面(停止绘制)，创建各块的悬浮窗口(隐藏)：宽度、纹理范围、显示在面板之上', t => {
  const rig = connected(t, { list: [KB], pad: PAD });
  rig.frame();
  assert.deepEqual([rig.opened.filter(id => id === 'a.pad'), rig.page('a.pad').painting], [['a.pad'], false]);
  const made = pieces(rig);
  assert.deepEqual(made.map(o => [o?.visible, o?.meters, o?.bounds, o?.sort]), [
    [false, 0.3, [0.25, 0.8, 0.75, 1], 20],
    [false, 0.08, [0, 0, 0.25, 0.75], 20],
    [false, 0.08, [0.75, 0, 1, 0.75], 20],
    [false, 0.12, [0.3125, 0, 0.6875, 0.75], 20],
  ]);
  assert.equal(rig.overlay(PAD.id)?.handle, made[0]?.handle);
  rig.session.stop();
});

test('显示：进入时各块显示、页面开始绘制，位于所跟随的设备旁且正面朝向眼睛；同一张纹理提交给每一块；退出时隐藏并停止绘制', t => {
  const rig = padShown(t);
  enter(rig);
  rig.frame();
  const eye = position(HEAD);
  const devices = { head: HEAD, left: LEFT, right: RIGHT };
  assert.deepEqual(pieces(rig).map(o => o?.visible), [true, true, true, true]);
  assert.equal(rig.page('a.pad').painting, true);
  PAD.pieces.forEach((piece, i) => {
    const o = pieces(rig)[i];
    assert.ok(o);
    assert.deepEqual([o.device, o.pose], [null, piecePose(devices[piece.anchor], piece.at, eye)], `第 ${i} 块`);
  });
  rig.page('a.pad').send(1);
  rig.frame(2);
  const textures = pieces(rig).map(o => o?.texture);
  assert.ok(textures[0]);
  assert.ok(textures.every(x => x === textures[0]));
  leave(rig);
  assert.deepEqual([pieces(rig).map(o => o?.visible), rig.page('a.pad').painting], [[false, false, false, false], false]);
  rig.session.stop();
});

test('显示：长按左摇杆时左手旁显示进度圆环并按格重绘；松开或进入后隐藏', t => {
  const rig = padShown(t);
  rig.vr.press(ENTER, SOURCE.left, true);
  rig.frame(20);
  const ring = rig.vr.find(RING_KEY);
  assert.ok(ring);
  assert.equal(ring.visible, true);
  assert.ok(rig.count('place', ring) >= 19);
  const drawn = rig.args('setPixels').filter(a => a[0] === ring.handle).length;
  assert.ok(drawn >= 10 && drawn <= 24, `重绘次数 ${drawn}`);
  rig.vr.press(ENTER, SOURCE.left, false);
  rig.frame();
  assert.equal(ring.visible, false);
  enter(rig);
  assert.deepEqual([ring.visible, notes(rig)], [false, ['pad: on']]);
  rig.session.stop();
});

test('远程服务 panels：状态包含已连接手柄的种类(获取模型名后提供，断开后为 null)；bindings 在桌面上打开绑定界面，初始显示手柄输入的动作集', t => {
  const rig = connected(t, { list: [KB], pad: PAD });
  assert.equal(rig.panels.controller, null);   // 已连接，尚未获取模型名
  rig.vr.setModel(1, 'valve_controller_knu_1_0_left');
  rig.frame(2);
  assert.equal(rig.panels.controller, 'index');
  rig.remote.bindings({ component: 'a.list', where: 'process' });
  assert.deepEqual(rig.args('openBindings'), [['yanuo.foxpanel', rig.vr.id('set', '/actions/pad')]]);
  rig.session.stop();
  assert.equal(rig.panels.controller, null);
  rig.remote.bindings({ component: 'a.list', where: 'process' });
  assert.equal(rig.calls.filter(c => c.name === 'openBindings').length, 1);
});

test('远程服务 panels：没有手柄输入面板时 bindings 同样显示手柄输入的动作集', t => {
  const rig = connected(t);
  rig.remote.bindings({ component: 'a.list', where: 'process' });
  assert.deepEqual(rig.args('openBindings'), [['yanuo.foxpanel', rig.vr.id('set', '/actions/pad')]]);
  rig.session.stop();
});

test('显示：手柄输入面板移除后关闭页面、释放悬浮窗口并退出手柄输入', t => {
  const rig = padShown(t);
  enter(rig);
  assert.equal(pieces(rig)[1]?.visible, true);
  rig.padPanel = null;
  rig.frame();
  assert.deepEqual([rig.page('a.pad').closed, pieces(rig).map(o => o?.destroyed), notes(rig)], [true, [true, true, true, true], ['pad: on', 'pad: off (lost)']]);
  rig.session.stop();
});

// ---------- 手柄输入面板出错 ----------

const warns = (rig: Rig): string[] => rig.logs.filter(line => line.startsWith('warn: pad view'));
const openedPads = (rig: Rig): number => rig.opened.filter(id => id === PAD.id).length;
const STOPPED = `warn: pad view ${PAD.id}: stopped after repeated errors`;
const SECOND = 101;   // 超过 1 秒的帧数

test('出错：手柄输入期间共享纹理打不开，连接保持、平常的面板照常显示；暂停 1 秒后重建悬浮窗口并继续显示', t => {
  const rig = padShown(t);
  enter(rig);
  rig.gpu.fail('beginCopy', '打不开共享纹理');
  rig.page(PAD.id).send(1);
  rig.frame();
  assert.deepEqual(warns(rig), [`warn: pad view ${PAD.id}: 打不开共享纹理`]);
  assert.deepEqual([rig.session.connected, rig.connects, rig.panel().visible, rig.page().painting], [true, 1, true, true]);
  assert.deepEqual([rig.page(PAD.id).painting, rig.page(PAD.id).closed, rig.page(PAD.id).released, rig.page(PAD.id).early], [false, false, [1], []]);
  rig.gpu.fail('beginCopy', null);
  rig.frame(50);
  assert.ok(pieces(rig).every(o => !o || o.destroyed));   // 暂停期间不创建悬浮窗口
  rig.frame(SECOND - 50);
  assert.deepEqual([pieces(rig).map(o => o?.visible), rig.page(PAD.id).painting, openedPads(rig)], [[true, true, true, true], true, 1]);
  rig.page(PAD.id).send(2);
  rig.frame(2);
  assert.ok(pieces(rig).every(o => o?.texture));
  assert.deepEqual([warns(rig).length, notes(rig)], [1, ['pad: on']]);
  rig.session.stop();
});

test('出错：提交时显卡设备丢失不计入手柄输入面板，断开连接', t => {
  const rig = padShown(t);
  enter(rig);
  t.mock.method(rig.gpu, 'beginCopy', () => { throw new GpuLost('显卡设备丢失'); });
  rig.page(PAD.id).send(1);
  rig.frame();
  assert.deepEqual([rig.session.connected, warns(rig)], [false, []]);
  rig.session.stop();
});

test('出错：页面打开即失败时每隔 1 秒重试一次，3 次后停用；停用后长按左摇杆无效，重新连接后重试', t => {
  const rig = shown(t, { list: [KB], pad: PAD });
  for (let i = 1; i <= 3; i++) {
    assert.equal(openedPads(rig), i);
    const page = rig.page(PAD.id);
    page.report('failed', 'cannot open the page');
    assert.equal(page.closed, true);
    rig.frame(50);
    assert.equal(openedPads(rig), i);
    rig.frame(SECOND - 50);
  }
  rig.frame(1500);
  assert.equal(openedPads(rig), 3);
  assert.deepEqual(warns(rig), [...Array.from({ length: 3 }, () => `warn: pad view ${PAD.id}: cannot open the page`), STOPPED]);
  enter(rig);
  assert.deepEqual([notes(rig), rig.session.connected, rig.panel().visible], [[], true, true]);
  rig.session.stop();
  rig.session.start();
  rig.frame();
  assert.equal(openedPads(rig), 4);
  enter(rig);
  assert.deepEqual([notes(rig), pieces(rig).map(o => o?.visible)], [['pad: on'], [true, true, true, true]]);
  rig.session.stop();
});

test('出错：悬浮窗口持续创建失败时每隔 1 秒重试一次，3 次后停用并关闭页面；面板更换后重试', t => {
  const rig = shown(t, { list: [KB] });
  rig.vr.fail('overlay', '键已被占用');
  rig.padPanel = PAD;
  rig.frame(50);
  assert.deepEqual(warns(rig), [`warn: pad view ${PAD.id}: 键已被占用`]);
  rig.frame(1500);
  assert.deepEqual(warns(rig), [...Array.from({ length: 3 }, () => `warn: pad view ${PAD.id}: 键已被占用`), STOPPED]);
  assert.deepEqual([openedPads(rig), rig.page(PAD.id).closed, rig.session.connected], [1, true, true]);
  rig.vr.fail('overlay', null);
  rig.frame(SECOND);
  assert.equal(openedPads(rig), 1);
  rig.padPanel = { ...PAD, pieces: PAD.pieces.slice(0, 2) };
  rig.frame();
  assert.equal(openedPads(rig), 2);
  assert.ok(rig.vr.find(pieceKey(PAD.id, 1)));
  rig.session.stop();
});

test('出错：手柄输入期间停用时退出手柄输入，恢复主动作集', t => {
  const rig = padShown(t);
  enter(rig);
  for (let i = 0; i < 3; i++) {
    rig.page(PAD.id).report('failed', 'crashed');
    rig.frame(SECOND);
  }
  assert.deepEqual([warns(rig).at(-1), notes(rig)], [STOPPED, ['pad: on', 'pad: off (lost)']]);
  assert.deepEqual(rig.args('activate').at(-1), [{ set: rig.vr.id('set', '/actions/main'), priority: 0 }]);
  rig.session.stop();
});

test('显示：SteamVR 未能显示手柄输入面板时，下一帧重试', t => {
  const rig = padShown(t);
  const show = rig.vr.show.bind(rig.vr);
  const all = (): boolean[] => pieces(rig).map(o => o?.visible === true);
  for (const at of [0, 1]) {
    const target = pieces(rig)[at]?.handle;
    let calls = 0;
    rig.vr.show = h => (h === target && calls++ === 0 ? false : show(h));
    enter(rig);
    rig.frame(2);
    assert.equal(calls, 2);
    assert.deepEqual(all(), PAD.pieces.map(() => true));
    leave(rig);
    assert.deepEqual(all(), PAD.pieces.map(() => false));
  }
});
