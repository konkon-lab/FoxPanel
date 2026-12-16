import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PAD_OFF, padNote, padStep, tiltSlot, type PadButtons, type PadFrame, type PadKey, type PadState, type Side } from '../components/steamvr/src/pad.ts';
import { BLOCK, connected, DOT, KB, LEFT, settingsWith, shown, SOURCE, type Rig } from './vr-helpers.ts';

// ---------- 判断 ----------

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

// 从 state 起逐帧计算，一帧 0.1 秒；返回最终状态和发生的事件(按日志中的写法)
function run(state: PadState, frames: readonly PadFrame[]): { state: PadState; notes: string[] } {
  const notes: string[] = [];
  let s = state;
  for (const f of frames) {
    const r = padStep(s, f, 0.1);
    s = r.state;
    notes.push(...r.events.map(padNote));
  }
  return { state: s, notes };
}
const hold = (n: number): PadFrame[] => Array.from({ length: n }, () => frame({ enter: true }));
// 已进入且所有键均松开的状态
const ON: PadState = run(PAD_OFF, [...hold(4), frame()]).state;

test('进入：左摇杆按满 0.4 秒后进入；未按满即松开不计，再次按下时重新计时', () => {
  assert.deepEqual(run(PAD_OFF, hold(3)).notes, []);
  assert.deepEqual(run(PAD_OFF, hold(4)).notes, ['pad: on']);
  assert.deepEqual(run(PAD_OFF, [...hold(3), frame(), ...hold(3)]).notes, []);
});

test('进入：手柄不可用或系统菜单打开时的按下不计，恢复后需松开再按', () => {
  const away = frame({ enter: true, usable: false });
  assert.deepEqual(run(PAD_OFF, [away, ...hold(6)]).notes, []);
  assert.deepEqual(run(PAD_OFF, [away, frame(), ...hold(4)]).notes, ['pad: on']);
});

test('按键：每次按下报告一次，按住不重复；同时按下的键分别报告', () => {
  const down = frame({ buttons: keys('left trigger', 'right high') });
  assert.deepEqual(run(ON, [down, down, frame(), down]).notes, ['pad: left trigger', 'pad: right high', 'pad: left trigger', 'pad: right high']);
});

test('按键：进入前已按下的键在松开之前不计', () => {
  const entered = run(PAD_OFF, hold(4)).state;
  const grip = frame({ buttons: keys('left stick', 'right grip') });
  assert.deepEqual(run(entered, [grip, grip]).notes, []);
  assert.deepEqual(run(entered, [grip, frame(), grip]).notes, ['pad: left stick', 'pad: right grip']);
});

test('退出：按下左摇杆，松开时退出；进入时仍按住的左摇杆松开不视为退出', () => {
  const entered = run(PAD_OFF, hold(4)).state;
  const stick = frame({ buttons: keys('left stick') });
  const kept = run(entered, [stick, frame()]);
  assert.deepEqual([kept.notes, kept.state.on], [[], true]);
  const left = run(kept.state, [stick, stick, frame()]);
  assert.deepEqual([left.notes, left.state], [['pad: left stick', 'pad: off (stick)'], PAD_OFF]);
  // 右摇杆按下不退出
  assert.equal(run(ON, [frame({ buttons: keys('right stick') }), frame()]).state.on, true);
});

test('退出：手柄不可用或系统菜单打开时立即退出，仍按住的进入键需松开再按', () => {
  const lost = run(ON, [frame({ usable: false })]);
  assert.deepEqual([lost.notes, lost.state.on], [['pad: off (lost)'], false]);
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
  assert.deepEqual(run(ON, [up, up, right, frame()]).notes, ['pad: tilt 0', 'pad: tilt 2', 'pad: tilt centre']);
  const entered = run(PAD_OFF, hold(4)).state;
  assert.deepEqual(run(entered, [up, right, frame(), up]).notes, ['pad: tilt 0']);
});

// ---------- 会话中的手柄输入 ----------

const ENTER = '/actions/main/in/PadEnter';
const pad = (key: string): string => `/actions/pad/in/${key}`;
const notes = (rig: Rig): string[] => rig.logs.filter(line => line.startsWith('pad: '));

// 长按左摇杆进入后松开；一帧 10 毫秒
function enter(rig: Rig): void {
  rig.vr.press(ENTER, SOURCE.left, true);
  rig.frame(41);
  rig.vr.press(ENTER, SOURCE.left, false);
  rig.frame();
}
const padShown = (t: TestContext): Rig => shown(t, { list: [KB], pad: true });

test('会话：未启用手柄输入时不获取其句柄，长按左摇杆无响应', t => {
  const rig = connected(t);
  rig.vr.press(ENTER, SOURCE.left, true);
  rig.frame(100);
  assert.deepEqual([notes(rig), rig.args('handle').some(a => String(a[1]).startsWith('/actions/pad'))], [[], false]);
  rig.session.stop();
});

test('会话：进入后持续以最高优先级激活手柄输入的动作集(与 blockInput 无关)，两只手柄各振动一次', t => {
  const rig = shown(t, { list: [KB], pad: true, settings: settingsWith({ blockInput: false }) });
  const main = rig.vr.id('set', '/actions/main');
  const typing = rig.vr.id('set', '/actions/pad');
  rig.frame();
  assert.deepEqual(rig.args('activate').at(-1), [main, 0]);
  enter(rig);
  assert.deepEqual(notes(rig), ['pad: on']);
  rig.frame(5);
  assert.deepEqual(rig.args('activate').slice(-5), Array.from({ length: 5 }, () => [typing, BLOCK]));
  const haptic = rig.vr.id('action', '/actions/pad/out/Haptic');
  assert.deepEqual(rig.args('pulse').map(a => [a[0], a[1]]), [[haptic, rig.vr.id('source', SOURCE.left)], [haptic, rig.vr.id('source', SOURCE.right)]]);
  rig.session.stop();
});

test('会话：进入期间射线和总开关键停用：被指向的面板收到移出，圆点隐藏；按键和右摇杆写入日志', t => {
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
  for (const [key, side] of [['Trigger', 'left'], ['ButtonLow', 'right']] as const) {
    rig.vr.press(pad(key), SOURCE[side], true);
    rig.frame();
    rig.vr.press(pad(key), SOURCE[side], false);
    rig.frame();
  }
  rig.vr.tilt(pad('Stick'), SOURCE.right, { x: 0, y: -1 });
  rig.frame();
  assert.deepEqual(notes(rig), ['pad: on', 'pad: left trigger', 'pad: right low', 'pad: tilt 4']);
  rig.session.stop();
});

test('会话：按下左摇杆后退出，恢复主动作集和射线', t => {
  const rig = padShown(t);
  enter(rig);
  rig.vr.press(pad('StickPress'), SOURCE.left, true);
  rig.frame();
  rig.vr.press(pad('StickPress'), SOURCE.left, false);
  rig.frame(2);
  assert.deepEqual(notes(rig), ['pad: on', 'pad: left stick', 'pad: off (stick)']);
  assert.deepEqual(rig.args('activate').at(-1), [rig.vr.id('set', '/actions/main'), 0]);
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
  assert.deepEqual(rig.args('activate').at(-1), [rig.vr.id('set', '/actions/main'), 0]);
  rig.session.stop();
});
