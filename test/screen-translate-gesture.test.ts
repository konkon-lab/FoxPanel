import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blocks, GRIP_MIN, GRIP_REST, GRIP_SLACK, gripped, HOLD_MS, RELEASE_MS, REST, stepGesture, touched, type GestureEvent, type GestureInput, type GestureState, type Grip,
} from '../components/screen-translate/src/gesture.ts';
import type { Rect } from '../components/screen-translate/src/frame.ts';

const rectOf = (width: number): Rect => ({ center: [0, 1.6, -0.4], right: [1, 0, 0], up: [0, 1, 0], normal: [0, 0, 1], width, height: 0.2 });
const RECT = rectOf(0.3);
// 两只手的握把：布尔值表示不报告力度的手柄是否按下握把键，数值表示报告力度的手柄的力度
const grip = (v: boolean | number): Grip => (typeof v === 'number' ? { force: v, key: false } : { force: null, key: v });
const grips = (left: boolean | number, right: boolean | number): Pick<GestureInput, 'grips'> => ({ grips: [grip(left), grip(right)] });
const BOTH: GestureInput = { ...grips(true, true), triggers: [false, false], shoot: false, rect: RECT, dtMs: 10 };

// 依次走几帧，按住 holdMs 毫秒出框，力度到 gripForce 算按住；返回最后的状态和途中的事件
function run(start: GestureState, inputs: readonly Partial<GestureInput>[], holdMs = HOLD_MS, gripForce = 0.5): { state: GestureState; events: GestureEvent[] } {
  let state = start;
  const events: GestureEvent[] = [];
  for (const patch of inputs) {
    const r = stepGesture(state, { ...BOTH, ...patch }, { holdMs, gripForce });
    state = r.state;
    if (r.event) events.push(r.event);
  }
  return { state, events };
}

// 取景框显示着的状态
const framing = (): GestureState => run(REST, [{}, { dtMs: HOLD_MS }]).state;

test('常量：默认按住 250 毫秒出框，松开 120 毫秒取消', () => {
  assert.deepEqual([HOLD_MS, RELEASE_MS], [250, 120]);
});

test('两只握把都按着、取景矩形成立满 250 毫秒才出框：249 毫秒不出', () => {
  const armed = run(REST, [{}]);
  assert.deepEqual([armed.state.phase, armed.events, blocks(armed.state)], ['arming', [], false]);
  const short = run(armed.state, [{ dtMs: 249 }]);
  assert.deepEqual([short.state.phase, short.events], ['arming', []]);
  const full = run(short.state, [{ dtMs: 1 }]);
  assert.deepEqual([full.state.phase, full.events, blocks(full.state)], ['framing', [{ kind: 'show', rect: RECT }], true]);
});

test('出框所需按住时长由参数决定：600 毫秒、40 毫秒各自到时才出现；0 毫秒时握把按住后的下一帧即出现', () => {
  for (const hold of [600, 40]) {
    const short = run(REST, [{}, { dtMs: hold - 1 }], hold);
    assert.deepEqual([short.state.phase, short.events], ['arming', []], `${hold}`);
    assert.deepEqual(run(short.state, [{ dtMs: 1 }], hold).events, [{ kind: 'show', rect: RECT }], `${hold}`);
  }
  assert.deepEqual(run(REST, [{}], 0).events, []);
  assert.deepEqual(run(REST, [{}, {}], 0).events, [{ kind: 'show', rect: RECT }]);
});

test('握把：力度达到设定值才视为按住，按住后回落不超过 0.1 仍视为按住；取景键按下时不看力度；不报告力度时只看取景键', () => {
  assert.deepEqual([GRIP_REST, GRIP_MIN, GRIP_SLACK], [0.1, 0.15, 0.1]);
  const held = (force: number, need: number): boolean[] => [gripped(grip(force), need, false), gripped(grip(force), need, true)];
  assert.deepEqual([held(0.5, 0.5), held(0.49, 0.5), held(0.41, 0.5), held(0.39, 0.5)], [[true, true], [false, true], [false, true], [false, false]]);
  assert.deepEqual([held(1, 1), held(0.95, 1), held(0.85, 1)], [[true, true], [false, true], [false, false]]);
  assert.deepEqual([true, false].map(key => gripped({ force: null, key }, 1, false)), [true, false]);
  assert.deepEqual([0, 0.3].map(force => gripped({ force, key: true }, 1, false)), [true, true]);
});

test('握把：设定力度为 0 时，手指轻放在握把上的微小读数不视为按住；按住后降至 0.1 才视为松开', () => {
  for (const need of [0, 0.05, 0.1]) {
    assert.deepEqual([0, 0.004, 0.1, 0.14, 0.15].map(f => gripped(grip(f), need, false)), [false, false, false, false, true], `${need}`);
    assert.deepEqual([0.1, 0.11].map(f => gripped(grip(f), need, true)), [false, true], `${need}`);
  }
  assert.deepEqual([0, 0.004, 0.1, 0.11].map(f => touched(grip(f))), [false, false, false, true]);
  assert.deepEqual([touched({ force: null, key: true }), touched({ force: 0, key: true }), touched({ force: null, key: false })], [true, true, false]);
});

test('握把的力度在设置的力度上下浮动：到过一次之后的小幅回落不打断计时，也不取消取景；低得多的才算松开', () => {
  const wobble = [0.5, 0.49, 0.52, 0.47, 0.51].map(f => grips(f, 0.9));
  const armed = run(REST, [...wobble, ...wobble, ...wobble, ...wobble, ...wobble]);
  assert.deepEqual([armed.state, armed.events], [{ phase: 'arming', heldMs: 240 }, []]);
  const shown = run(armed.state, [grips(0.48, 0.9), { ...grips(0.45, 0.9), dtMs: RELEASE_MS }]);
  assert.deepEqual(shown.events.map(e => e.kind), ['show', 'move']);
  assert.deepEqual(run(shown.state, [{ ...grips(0.35, 0.9), dtMs: RELEASE_MS }]).events, [{ kind: 'hide' }]);
  // 还没到过的不算
  assert.deepEqual(run(REST, [grips(0.49, 0.9), grips(0.49, 0.9)]).state, REST);
  assert.deepEqual(run(armed.state, [grips(0.35, 0.9)]).state, REST);
});

test('截图后握把力度低于设定值但未完全松开时继续屏蔽按键；传感器无法归零的残余读数不影响判断', () => {
  for (const need of [0, 0.5, 1]) {
    const start = run(REST, [grips(1, 1), { ...grips(1, 1), dtMs: HOLD_MS }, { ...grips(1, 1), triggers: [true, false], shoot: true }], HOLD_MS, need).state;
    for (const patch of [grips(0.3, 0.3), grips(0, 0.3), grips(0.11, 0)]) {
      const r = run(start, [patch], HOLD_MS, need);
      assert.deepEqual([r.state.phase, blocks(r.state)], ['draining', true], `${need}`);
    }
    assert.deepEqual(run(start, [grips(0.004, 0.06)], HOLD_MS, need).state, REST, `${need}`);
  }
});

test('只按一只握把、取景矩形不成立、按着扳机时不开始计时', () => {
  for (const patch of [grips(true, false), grips(false, true), { rect: null }, { triggers: [true, false] }, { triggers: [false, true] }] as const) {
    assert.deepEqual(run(REST, [patch, patch]), { state: REST, events: [] });
  }
});

test('计时途中松一只握把、取景矩形不成立、按下扳机都回到空闲，之后重新计满 250 毫秒', () => {
  for (const patch of [grips(false, true), { rect: null }, { triggers: [false, true] }] as const) {
    const broken = run(REST, [{}, { dtMs: 200 }, patch]);
    assert.deepEqual(broken, { state: REST, events: [] });
    const again = run(broken.state, [{}, { dtMs: 249 }]);
    assert.deepEqual([again.state.phase, again.events], ['arming', []]);
    assert.equal(run(again.state, [{ dtMs: 1 }]).events[0]?.kind, 'show');
  }
});

test('取景中每帧带着这一帧的矩形发 move', () => {
  const wide = rectOf(0.5);
  const r = run(framing(), [{}, { rect: wide }]);
  assert.deepEqual(r.events, [{ kind: 'move', rect: RECT }, { kind: 'move', rect: wide }]);
  assert.deepEqual(r.state, { phase: 'framing', lostMs: 0, rect: wide });
});

test('取景中一只握把松开不足 120 毫秒后重新按下不取消；满 120 毫秒则取消', () => {
  const loose = { ...grips(true, false), dtMs: 60 };
  const back = run(framing(), [loose, { ...loose, dtMs: 59 }, {}, loose, { ...loose, dtMs: 59 }]);
  assert.deepEqual([back.state.phase, back.events.map(e => e.kind)], ['framing', ['move']]);
  const gone = run(back.state, [{ ...loose, dtMs: 1 }]);
  assert.deepEqual([gone.state.phase, gone.events, blocks(gone.state)], ['draining', [{ kind: 'hide' }], true]);
});

test('取景中握把松开的帧不移动取景框，状态中保留最近一个成立的矩形', () => {
  const r = run(framing(), [{ rect: rectOf(0.5), ...grips(true, false), dtMs: 30 }, { rect: null, dtMs: 30 }]);
  assert.deepEqual([r.state, r.events], [{ phase: 'framing', lostMs: 60, rect: RECT }, []]);
});

test('取景中取景矩形不成立满 120 毫秒也取消', () => {
  const r = run(framing(), [{ rect: null, dtMs: 119 }, { rect: null, dtMs: 1 }]);
  assert.deepEqual([r.state.phase, r.events], ['draining', [{ kind: 'hide' }]]);
});

test('取景中扳机按下的那一帧截图，带最近一个成立的矩形；按住不放不再发', () => {
  const wide = rectOf(0.5);
  const shot = run(framing(), [{ rect: wide }, { triggers: [false, true], shoot: true, rect: null }]);
  assert.deepEqual(shot.events, [{ kind: 'move', rect: wide }, { kind: 'capture', rect: wide }]);
  assert.equal(shot.state.phase, 'draining');
  const held = run(shot.state, [{ triggers: [false, true] }, { triggers: [false, true], shoot: true }]);
  assert.deepEqual([held.state.phase, held.events], ['draining', []]);
});

test('握把刚松开、尚未到取消时间时按扳机仍然截图', () => {
  const r = run(framing(), [{ ...grips(false, true), dtMs: 50 }, { ...grips(false, true), triggers: [true, false], shoot: true, dtMs: 10 }]);
  assert.deepEqual(r.events, [{ kind: 'capture', rect: RECT }]);
});

test('截图或取消后握把和扳机全部松开才回到空闲，其间持续屏蔽按键；此后须重新按满 250 毫秒', () => {
  const start = run(framing(), [{ triggers: [true, false], shoot: true }]).state;
  const none: Partial<GestureInput> = { ...grips(false, false), triggers: [false, false] };
  const some: Partial<GestureInput>[] = [{}, grips(true, false), { ...grips(false, false), triggers: [true, false] }, grips(false, true)];
  for (const patch of some) {
    const r = run(start, [patch]);
    assert.deepEqual([r.state.phase, r.events, blocks(r.state)], ['draining', [], true]);
  }
  const free = run(start, [none]);
  assert.deepEqual([free.state, blocks(free.state)], [REST, false]);
  const again = run(free.state, [{}, { dtMs: 249 }]);
  assert.deepEqual([again.state.phase, again.events], ['arming', []]);
});
