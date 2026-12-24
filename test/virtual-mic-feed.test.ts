// 续写(src/main/virtual-mic/feed.ts)，用假驱动取采样：接上时的头部和起始位置、领先量、
// 一段的淡入淡出、各使用方的混音和同一使用方各段的先后。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Feed } from '../src/main/virtual-mic/feed.ts';
import { OFFSET, SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';
import { FakeDriver } from './virtual-mic-helpers.ts';
import {
  A, F, P, S, all, clip, drain, fadeIn, fadeOut, falling, filled, rig, rising, takeInto,
} from './virtual-mic-feed-rig.ts';

test('接上时写进程号、清零写入方留给以后的字节，从头部的 writeCount 接着写：声音从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处开始，头部里还有更多没取走的采样时从它们之后 PREROLL_SAMPLES 处开始', () => {
  {
    const driver = new FakeDriver(5000n);
    driver.mem.bytes.fill(0xaa, OFFSET.writerPid + 4, 256);
    const feed = new Feed();
    feed.attach(driver.mem, 4321);
    assert.deepEqual([feed.attached, feed.capturing], [true, false], '续写一次之后才知道有没有程序在录');
    assert.equal(driver.mem.u32(OFFSET.writerPid), 4321);
    assert.ok(driver.mem.bytes.subarray(OFFSET.writerPid + 4, 256).every(b => b === 0));
    assert.equal(driver.mem.u64(OFFSET.writeCount), 5000n);
    clip(feed, 'a', 1, filled(2000, 1000));
    assert.equal(feed.pump(0).wrote, 2000);
    assert.equal(driver.mem.u64(OFFSET.writeCount), 5000n + BigInt(S + 2000));
    const tape = drain(driver, feed);
    assert.equal(tape.length, S + 2000);
    assert.ok(all(tape, 0, S, 0));
    assert.equal(tape[S], fadeIn(1000, 0));
    assert.equal(tape[S + 1000], 1000);
    assert.equal(feed.capturing, true);
    feed.attach(null, 4321);
    assert.deepEqual([feed.attached, feed.capturing], [false, false]);
  }
  {
    const driver = new FakeDriver(5000n);
    driver.mem.setU64(OFFSET.writeCount, 8000n);   // 上一个写入方写到 8000，驱动还没取
    const feed = new Feed();
    feed.attach(driver.mem, 1);
    assert.equal(driver.mem.u64(OFFSET.writeCount), 8000n);
    clip(feed, 'a', 1, filled(2000, 1000));
    feed.pump(0);
    assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(8000 + P + 2000));
    const tape = drain(driver, feed);
    assert.equal(tape.length, 3000 + P + 2000);
    assert.ok(all(tape, 3000, 3000 + P, 0));
    assert.equal(tape[3000 + P], fadeIn(1000, 0));
  }
});

test('写到领先驱动读位置 AHEAD_SAMPLES 为止，取走多少补多少', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'a', 1, filled(SAMPLE_RATE, 1000));
  assert.equal(feed.pump(0).wrote, A - S);
  assert.equal(feed.pump(0).wrote, 0);
  driver.take(4800);
  assert.equal(feed.pump(20).wrote, 4800);
  assert.equal(driver.mem.u64(OFFSET.writeCount) - driver.read, BigInt(A));
  assert.deepEqual(faults, []);
});

test('一段的开头淡入、结尾淡出各 FADE_SAMPLES，中间原样', () => {
  const { driver, feed, faults } = rig();
  const length = F * 4;
  clip(feed, 'a', 1, filled(length, 10000));
  const tape = drain(driver, feed);
  assert.equal(tape.length, S + length);
  assert.ok(all(tape, 0, S, 0));
  assert.equal(tape[S], fadeIn(10000, 0));
  assert.equal(tape[S + F - 1], 10000);
  assert.ok(all(tape, S + F, S + length - F, 10000));
  assert.equal(tape[S + length - F], fadeOut(10000, F));
  assert.equal(tape[S + length - 1], fadeOut(10000, 1));
  assert.ok(rising(tape, S, S + F));
  assert.ok(falling(tape, S + length - F, S + length));
  assert.deepEqual(faults, []);
});

test('不同使用方的声音相加，超出 16 位的截断；同一使用方的各段一段接一段', () => {
  const { driver, feed, faults } = rig();
  const length = F * 3;
  for (const owner of ['a', 'b']) clip(feed, owner, 1, filled(length, 30000));
  clip(feed, 'a', 2, filled(length, -100));
  const tape = drain(driver, feed);
  assert.equal(tape.length, S + length * 2);
  assert.equal(tape[S + length / 2], 32767);
  assert.equal(tape[S + length - 1], fadeOut(30000, 1) * 2);
  assert.equal(tape[S + length + length / 2], -100);
  assert.deepEqual(faults, []);
});

test('一个使用方赶在实时之前一块块送(50 毫秒一块)，另一个使用方有一段长的正放着：前一个接着自己写到的地方加进已写的范围，中间没有空洞', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'long', 1, filled(SAMPLE_RATE * 3, 1000));
  const CHUNK = SAMPLE_RATE / 20;
  const COUNT = 30;
  const tape: number[] = [];
  feed.begin('stream', 1, 0);
  let sent = 0;
  for (let i = 0; i < 250; i++) {
    const now = i * 20;
    if (i >= 5 && i % 2 === 1 && sent < COUNT) {
      assert.equal(feed.audio('stream', 1, filled(CHUNK, 10000), now), 'ok');
      if (++sent === COUNT) assert.ok(feed.end('stream', 1));
    }
    feed.pump(now);
    takeInto(driver, 960, tape);
  }
  drain(driver, feed, tape, 5000);
  const loud = tape.flatMap((v, i) => (v > 1000 ? [i] : []));
  const first = loud[0] ?? -1;
  const last = loud.at(-1) ?? -1;
  assert.equal(first, 5 * 960 + S, '从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处起，在长的那段已写的范围里');
  assert.equal(last - first + 1, CHUNK * COUNT);
  assert.ok(all(tape, first + F, last + 1 - F, 11000));
  assert.equal(tape.length, S + SAMPLE_RATE * 3);
  assert.deepEqual(faults, []);
});
