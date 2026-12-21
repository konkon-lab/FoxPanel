// 续写(src/main/virtual-mic/feed.ts)的取消：正在放的一段从读位置之后淡出、没写出过的整段去掉、这个使用方后面的段接在淡出之后，
// 不动别的使用方；取消之后续写来晚了、取消时读不到驱动同一时刻的状态。
import test from 'node:test';
import assert from 'node:assert/strict';
import { OFFSET, SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';
import {
  A, F, G, P, S, all, clip, drain, fadeIn, fadeOut, falling, filled, rig, takeInto,
} from './virtual-mic-feed-rig.ts';

test('取消正在放的一段：最后一块已经写出也一样，从读位置之后 GUARD_SAMPLES 处淡出，再过 FADE_SAMPLES 就没有它了', () => {
  const read = P + 2000;   // 取消时的读位置：这一段从 S 起，淡出从它的第 2000 个采样起
  {
    const { driver, feed, faults } = rig();
    clip(feed, 'a', 1, filled(8000, 8000));
    feed.pump(0);
    const tape: number[] = [];
    takeInto(driver, read, tape);
    assert.ok(feed.cancel('a', 1));
    const stopAt = read + G + F;
    assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(stopAt), '写位置降到淡出的末尾');
    drain(driver, feed, tape);
    assert.equal(tape.length, stopAt);
    assert.equal(tape[read + G - 1], 8000);
    assert.equal(tape[read + G], fadeOut(8000, F));
    assert.equal(tape[stopAt - 1], fadeOut(8000, 1));
    assert.ok(falling(tape, read + G, stopAt));
    assert.deepEqual(faults, []);
  }
  {
    const { driver, feed, faults } = rig();
    clip(feed, 'bed', 1, filled(SAMPLE_RATE, 1000));
    clip(feed, 'a', 1, filled(8000, 8000));
    feed.pump(0);
    const tape: number[] = [];
    takeInto(driver, read, tape);
    assert.ok(feed.cancel('a', 1));
    drain(driver, feed, tape);
    const stopAt = read + G + F;
    assert.equal(tape[read + G - 1], 9000);
    assert.equal(tape[read + G], 1000 + fadeOut(8000, F));
    assert.equal(tape[stopAt - 1], 1000 + fadeOut(8000, 1));
    assert.ok(all(tape, stopAt, S + 8000 + 100, 1000), '别的使用方照常');
    assert.equal(tape.length, S + SAMPLE_RATE);
    assert.deepEqual(faults, []);
  }
});

test('取消：没写出过的整段去掉；写出过的一段取消后，这个使用方后面的段接在淡出之后重新写', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'a', 1, filled(4000, 5000));
  clip(feed, 'a', 2, filled(4000, -7000));
  feed.begin('a', 3, 0);
  feed.audio('a', 3, filled(8000, 3000), 0);
  feed.begin('a', 4, 0);
  feed.audio('a', 4, filled(100, 1), 0);
  assert.equal(feed.pump(0).wrote, A - S);   // 第 1 段 [3360, 7360)，第 2 段 [7360, 11360)，第 3 段写出 640 个
  assert.ok(feed.cancel('a', 4));
  assert.equal(feed.has('a', 4), false);
  const tape: number[] = [];
  const read = P + 1000;
  takeInto(driver, read, tape);
  assert.ok(feed.cancel('a', 1));
  const cut = read + G + F;
  assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(read + A), '后面的段马上接在淡出之后写到领先量');
  assert.ok(feed.end('a', 3));
  drain(driver, feed, tape);
  assert.equal(tape.length, cut + 4000 + 8000);
  assert.equal(tape[read + G - 1], 5000);
  assert.equal(tape[cut - 1], fadeOut(5000, 1));
  assert.equal(tape[cut], fadeIn(-7000, 0));
  assert.equal(tape.slice(cut, cut + 4000).filter(v => v === -7000).length, 4000 - 2 * F + 1);
  assert.equal(tape[cut + 4000], fadeIn(3000, 0));
  assert.equal(tape.slice(cut + 4000).filter(v => v === 3000).length, 8000 - 2 * F + 1);
  assert.equal(feed.busy, false);
  assert.deepEqual(faults, []);
});

test('取消在能改的范围里才开始写出的一段：整段去掉，前一段照常放完，后面的段接在前一段之后', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'a', 1, filled(4000, 5000));
  clip(feed, 'a', 2, filled(2000, -7000));
  clip(feed, 'a', 3, filled(2000, 3000));
  feed.pump(0);   // 第 1 段 [3360, 7360)，第 2 段 [7360, 9360)，第 3 段 [9360, 11360)
  const tape: number[] = [];
  takeInto(driver, P + 1000, tape);
  assert.ok(feed.cancel('a', 2));
  assert.equal(feed.has('a', 2), false);
  assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(S + 6000), '第 3 段马上接在第 1 段之后写出');
  drain(driver, feed, tape);
  assert.equal(tape.length, S + 6000);
  assert.ok(all(tape, S + F, S + 4000 - F, 5000), '第 1 段照常放完');
  assert.equal(tape[S + 4000 - 1], fadeOut(5000, 1));
  assert.equal(tape[S + 4000], fadeIn(3000, 0));
  assert.ok(all(tape, S + 4000 + F, S + 6000 - F, 3000));
  assert.ok(tape.every(v => v >= 0), '没有第 2 段的声音');
  assert.deepEqual(faults, []);
});

test('取消之后下一次续写来晚了：这个使用方后面已写出的段已经接在淡出之后，驱动接着取，不出空档、不取空', () => {
  for (const late of [10, 20, 40]) {   // 取消之后驱动这么多毫秒里一直在取，其间没有续写
    const { driver, feed, faults } = rig();
    clip(feed, 'a', 1, filled(4000, 8000));
    clip(feed, 'a', 2, filled(4000, -5000));
    feed.pump(0);   // 第 1 段 [3360, 7360)，第 2 段 [7360, 11360)
    const tape: number[] = [];
    takeInto(driver, P + 2000, tape);
    assert.ok(feed.cancel('a', 1));
    const cut = P + 2000 + G + F;
    for (let ms = 0; ms < late; ms += 10) takeInto(driver, 480, tape);
    assert.equal(driver.dry, 0, `${late} 毫秒`);
    drain(driver, feed, tape, late);
    assert.equal(tape.length, cut + 4000, `${late} 毫秒`);
    assert.equal(tape[cut - 1], fadeOut(8000, 1));
    assert.equal(tape[cut], fadeIn(-5000, 0), `${late} 毫秒：第 2 段紧接着淡出`);
    assert.ok(all(tape, cut + F, cut + 4000 - F, -5000));
    assert.equal(driver.dry, 1, '只有最后放完的一次');
    assert.deepEqual(faults, []);
  }
});

test('取消时读不到驱动同一时刻的状态：截断留给下一次写；别的使用方取消时一起截断，后面的段接在淡出之后', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'a', 1, filled(4000, 8000));
  clip(feed, 'a', 2, filled(4000, -5000));
  clip(feed, 'b', 1, filled(4000, 100));
  feed.pump(0);
  const tape: number[] = [];
  takeInto(driver, P + 2000, tape);
  driver.mem.setU32(OFFSET.sequence, driver.sequence + 1);   // 驱动正改着头部
  assert.ok(feed.cancel('a', 1));
  assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(S + 8000), '没动共享内存');
  driver.publish();
  assert.ok(feed.cancel('b', 1));
  const cut = P + 2000 + G + F;
  for (let ms = 0; ms < 40; ms += 10) takeInto(driver, 480, tape);
  assert.equal(driver.dry, 0);
  drain(driver, feed, tape, 40);
  assert.equal(tape.length, cut + 4000);
  assert.equal(tape[cut - 1], fadeOut(8000, 1) + fadeOut(100, 1));
  assert.equal(tape[cut], fadeIn(-5000, 0));
  assert.ok(all(tape, cut + F, cut + 4000 - F, -5000));
  assert.deepEqual(faults, []);
});
