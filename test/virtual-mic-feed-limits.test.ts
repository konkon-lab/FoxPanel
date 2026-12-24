// 续写(src/main/virtual-mic/feed.ts)：各使用方互不影响、上限、各方法的返回值、驱动一包的大小和能改的范围、
// 头部被别的写入方改过时从哪里接着写。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Feed, OWNER_MAX_CLIPS, OWNER_MAX_SAMPLES } from '../src/main/virtual-mic/feed.ts';
import { OFFSET, RING_SAMPLES, SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';
import { FakeDriver } from './virtual-mic-helpers.ts';
import { A, G, F, P, S, filled, fadeIn, fadeOut, rig, takeInto, drain, clip, all } from './virtual-mic-feed-rig.ts';

test('一个使用方取消、忘掉时不动别的使用方：两个一起放出的等于各自单独放出的相加', () => {
  // 值为 0 的一段长的让驱动一直取得到，几次运行的读位置走得一样
  const run = (owners: readonly string[]): number[] => {
    const { driver, feed, faults } = rig();
    const on = (owner: string): boolean => owners.includes(owner);
    clip(feed, 'bed', 1, filled(SAMPLE_RATE * 2, 0));
    if (on('a')) {
      clip(feed, 'a', 1, filled(8000, 1000));
      clip(feed, 'a', 2, filled(8000, -2000));
    }
    if (on('b')) {
      assert.ok(feed.begin('b', 1, 0));
      assert.equal(feed.audio('b', 1, filled(1000, 3000), 0), 'ok');
    }
    feed.pump(0);
    const tape: number[] = [];
    takeInto(driver, P + 3000, tape);   // b 排着的放完了
    if (on('b')) assert.equal(feed.audio('b', 1, filled(2000, 3000), 60), 'ok');   // 送到了，还没续写
    if (on('a')) assert.ok(feed.cancel('a', 1));
    takeInto(driver, 960, tape);
    feed.pump(80);
    takeInto(driver, 960, tape);
    if (on('b')) assert.equal(feed.audio('b', 1, filled(2000, -3000), 100), 'ok');
    if (on('a')) feed.forget('a');
    if (on('b')) assert.ok(feed.end('b', 1));
    takeInto(driver, 960, tape);
    drain(driver, feed, tape, 120);
    assert.deepEqual(faults, []);
    return tape;
  };
  const both = run(['a', 'b']);
  const a = run(['a']);
  const b = run(['b']);
  assert.equal(both.length, S + SAMPLE_RATE * 2);
  assert.equal(a.length, both.length);
  assert.equal(b.length, both.length);
  const mismatch = both.findIndex((v, i) => v !== (a[i] ?? 0) + (b[i] ?? 0));
  assert.equal(mismatch, -1, `第 ${mismatch} 个采样`);
  assert.ok(b.some(v => v === 3000) && b.some(v => v === -3000) && a.some(v => v === -2000));
});

test('上限：一个使用方最多 OWNER_MAX_CLIPS 段、OWNER_MAX_SAMPLES 个还没写出的采样；写出去的不再算，别的使用方不受影响', () => {
  const { feed } = rig();
  for (let id = 1; id <= OWNER_MAX_CLIPS; id++) assert.ok(feed.begin('a', id, 0), `第 ${id} 段`);
  assert.equal(feed.begin('a', OWNER_MAX_CLIPS + 1, 0), false);
  assert.ok(feed.begin('b', 1, 0));
  assert.equal(feed.audio('a', 1, new Int16Array(OWNER_MAX_SAMPLES - 10), 0), 'ok');
  assert.equal(feed.audio('a', 2, new Int16Array(10), 0), 'ok');
  assert.equal(feed.audio('a', 2, new Int16Array(1), 0), 'full');
  assert.equal(feed.audio('b', 1, new Int16Array(1000), 0), 'ok');
  assert.equal(feed.pump(0).wrote, A - S + 1000);
  assert.equal(feed.audio('a', 2, new Int16Array(A - S), 0), 'ok');
  assert.equal(feed.audio('a', 2, new Int16Array(1), 0), 'full');
  assert.ok(feed.cancel('a', OWNER_MAX_CLIPS));
  assert.ok(feed.begin('a', OWNER_MAX_CLIPS + 1, 0));
  assert.equal(feed.begin('a', OWNER_MAX_CLIPS + 2, 0), false);
});

test('begin、audio、end、cancel、forget 的结果；has 在一段放完之前一直为真，含取消后还在淡出', () => {
  const { driver, feed, faults } = rig();
  assert.equal(feed.audio('a', 1, filled(10, 1), 0), 'unknown');
  assert.equal(feed.end('a', 1), false);
  assert.equal(feed.cancel('a', 1), false);
  assert.ok(feed.begin('a', 1, 0));
  assert.equal(feed.begin('a', 1, 0), false);
  assert.ok(feed.begin('b', 1, 0), '编号各使用方分开');
  assert.equal(feed.audio('a', 2, filled(10, 1), 0), 'unknown');
  assert.equal(feed.audio('a', 1, filled(4800, 1000), 0), 'ok');
  assert.equal(feed.audio('a', 1, new Int16Array(0), 0), 'ok');
  assert.ok(feed.end('a', 1));
  assert.equal(feed.end('a', 1), false);
  assert.equal(feed.audio('a', 1, filled(10, 1), 0), 'ended');
  feed.pump(0);
  const read = P + 2000;
  driver.take(read);
  assert.ok(feed.cancel('a', 1));
  assert.equal(feed.cancel('a', 1), false);
  assert.equal(feed.audio('a', 1, filled(10, 1), 0), 'cancelled');
  assert.equal(feed.audio('a', 1, new Int16Array(0), 0), 'cancelled');
  assert.ok(feed.has('a', 1), '还在淡出');
  assert.equal(feed.begin('a', 1, 0), false);
  const fadeEnd = read + G + F;
  driver.take(fadeEnd - read - 1);
  feed.pump(0);
  assert.ok(feed.has('a', 1));
  driver.take(1);
  feed.pump(0);
  assert.equal(feed.has('a', 1), false);
  assert.equal(feed.audio('a', 1, filled(10, 1), 0), 'unknown');
  assert.ok(feed.begin('a', 1, 0), '放完后编号能再用');
  feed.audio('a', 1, filled(100, 1), 0);
  feed.begin('a', 2, 0);
  feed.forget('a');
  assert.equal(feed.has('a', 1), false);
  assert.equal(feed.has('a', 2), false);
  assert.ok(feed.has('b', 1));
  assert.ok(feed.cancel('b', 1));
  assert.equal(feed.busy, false);
  assert.deepEqual(faults, []);
});

test('驱动一包的 3 倍比 GUARD_SAMPLES 长时，按 3 包算不能改的范围', () => {
  const { driver, feed, faults } = rig();
  driver.packet = 960;
  driver.publish();
  clip(feed, 'a', 1, filled(1000, 1000));
  feed.pump(0);
  assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(3 * 960 + P + 1000));
  assert.deepEqual(faults, []);
});

test('驱动一包变小时能改的范围不往回挪：按大包算不能改的不再改，隔着空档接着放的一段也不会连空档一起重放', () => {
  const { driver, feed, faults } = rig();
  driver.packet = 160;
  driver.publish();
  clip(feed, 'a', 1, filled(500, 1000));
  feed.begin('a', 2, 0);
  feed.audio('a', 2, filled(200, 2000), 0);
  feed.pump(0);   // 第 1 段 [3360, 3860)，第 2 段 [3860, 4060)
  const tape: number[] = [];
  takeInto(driver, P, tape);   // 读位置 1920
  driver.packet = 960;
  driver.publish();
  feed.audio('a', 2, filled(600, 3000), 10);
  feed.pump(10);   // 写位置落在 3 包以内：第 2 段从读位置之后 3 包再过 PREROLL_SAMPLES 处(6720)淡入接着放
  driver.packet = 160;
  driver.publish();
  assert.ok(feed.cancel('a', 1));   // 第 1 段都在按 960 算的 3 包以内
  assert.ok(feed.end('a', 2));
  drain(driver, feed, tape, 20);
  const back = P + 3 * 960 + P;
  assert.equal(tape.length, back + 600);
  assert.equal(tape[S], fadeIn(1000, 0));
  assert.ok(all(tape, S + F, S + 500 - F, 1000), '第 1 段照常放完');
  assert.equal(tape[S + 500], fadeIn(2000, 0));
  assert.equal(tape[S + 700 - 1], fadeOut(2000, 1));
  assert.ok(all(tape, S + 700, back, 0));
  assert.equal(tape[back], fadeIn(3000, 0));
  assert.ok(all(tape, back + F, back + 600 - F, 3000));
  assert.equal(tape.filter(v => v !== 0).length, 500 + 200 + 600);
  assert.deepEqual(faults, []);
});

test('头部被别的写入方改过：读位置跑到了写位置之后、或写位置领先超过一圈时，从读位置接着写；没有声音要写时不动头部的 writeCount', () => {
  {
    const driver = new FakeDriver();
    const feed = new Feed();
    feed.attach(driver.mem, 1);
    driver.mem.setU64(OFFSET.writeCount, 80_000n);   // 别的写入方写到这里，驱动取到了 70000
    driver.read = 70_000n;
    driver.publish();
    feed.pump(0);
    assert.equal(driver.mem.u64(OFFSET.writeCount), 80_000n);
    clip(feed, 'a', 1, filled(1000, 1));
    feed.pump(20);
    assert.equal(driver.mem.u64(OFFSET.writeCount), 70_000n + BigInt(S + 1000));
  }
  {
    const driver = new FakeDriver();
    driver.mem.setU64(OFFSET.writeCount, BigInt(RING_SAMPLES + 5000));
    const feed = new Feed();
    feed.attach(driver.mem, 1);
    clip(feed, 'a', 1, filled(1000, 1));
    feed.pump(0);
    assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(S + 1000));
  }
});
