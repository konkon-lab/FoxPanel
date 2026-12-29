import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { KeyboardState } from '@konkon-lab/foxpanel-sdk';
import { canHold, HOLD_MS, spaceHold } from '../components/_shared/space-hold.ts';
import { EMPTY_KEYBOARD } from '../components/ime/src/empty.ts';

// 按住空格说话(components/_shared/space-hold.ts)：何时可用、按住满时限开始语音输入、不满即松开是一个空格。

// 按住说话可用的键盘状态
const READY: KeyboardState = { ...EMPTY_KEYBOARD, canDictate: true, settings: { ...EMPTY_KEYBOARD.settings, holdToDictate: true } };

// 一个键区的空格：events 记录输入的空格、按住的样子和发出的操作，按先后
const timed = new WeakSet<TestContext>();   // 已启用模拟定时器的测试
function rig(t: TestContext, state: KeyboardState = READY) {
  if (!timed.has(t)) t.mock.timers.enable({ apis: ['setTimeout'] });
  timed.add(t);
  const kb = { state };
  const events: unknown[] = [];
  const hold = spaceHold({ get state() { return kb.state; }, act: a => { events.push(a); } }, () => { events.push('space'); }, on => { events.push(on ? 'held' : 'released'); });
  return { kb, events, hold, tick: (ms: number): void => t.mock.timers.tick(ms) };
}

const START = { kind: 'dictateHold', on: true };
const STOP = { kind: 'dictateHold', on: false };

test('按住说话是否可用：设置已开启、语音输入可用、不在语音输入中、没有输入串和候选', () => {
  assert.equal(canHold(READY), true);
  assert.equal(canHold({ ...READY, settings: { ...READY.settings, holdToDictate: false } }), false);
  assert.equal(canHold({ ...READY, canDictate: false }), false);
  assert.equal(canHold({ ...READY, dictating: true }), false);
  assert.equal(canHold({ ...READY, composition: 'ni' }), false);
  assert.equal(canHold({ ...READY, candidates: [{ index: 0, text: '你' }] }), false);
  // 输入框里有文字、有联想词不影响
  assert.equal(canHold({ ...READY, text: '你好', predictions: ['吗'] }), true);
});

test('按住空格：不满时限松开是一个空格；满时限开始语音输入、空格保持按下的样子，松开时结束；期间不输入空格', t => {
  const r = rig(t);
  assert.equal(r.hold.down(), true);
  r.tick(HOLD_MS - 1);
  assert.deepEqual(r.events, []);
  r.hold.up();
  assert.deepEqual(r.events, ['space']);
  // 松开之后时限不再起作用
  r.tick(HOLD_MS);
  assert.deepEqual(r.events, ['space']);

  r.events.length = 0;
  assert.equal(r.hold.down(), true);
  r.tick(HOLD_MS);
  assert.deepEqual(r.events, ['held', START]);
  // 语音输入开始后键盘状态变为语音输入中：按住的这一次仍由它接管
  r.kb.state = { ...READY, dictating: true };
  assert.equal(r.hold.down(), true);
  r.tick(HOLD_MS * 5);
  r.hold.up();
  r.hold.up();
  assert.deepEqual(r.events, ['held', START, 'released', STOP]);
});

test('按住空格：按住说话不可用时不接管，由键区按平常的空格处理；松开时不做任何事', t => {
  const r = rig(t, { ...READY, composition: 'ni' });
  assert.equal(r.hold.down(), false);
  r.tick(HOLD_MS);
  r.hold.up();
  assert.deepEqual(r.events, []);
});

test('按住空格：键区卸载时不输入空格，已开始的语音输入结束', t => {
  const early = rig(t);
  early.hold.down();
  early.hold.cancel();
  early.tick(HOLD_MS);
  assert.deepEqual(early.events, []);

  const speaking = rig(t);
  speaking.hold.down();
  speaking.tick(HOLD_MS);
  speaking.hold.cancel();
  assert.deepEqual(speaking.events, ['held', START, 'released', STOP]);
});
