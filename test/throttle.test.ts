// 警告日志的限频(src/shared/throttle.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { throttle } from '../src/shared/throttle.ts';

test('限频：各键分别计时，距上次放行满间隔后再次放行；未放行的不延长间隔', () => {
  const clock = { now: 0 };
  const fresh = throttle(1000, () => clock.now);
  assert.deepEqual([fresh('a'), fresh('a'), fresh('b')], [true, false, true]);
  clock.now = 999;
  assert.equal(fresh('a'), false);
  clock.now = 1000;
  assert.deepEqual([fresh('a'), fresh('a')], [true, false]);
});
