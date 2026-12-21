// 续写(src/main/virtual-mic/feed.ts)，用假驱动取采样：排着的采样放完之后同一段接着送、另起一节、
// 另起之后取消，以及没在写的使用方新的一段离读位置的距离。
import test from 'node:test';
import assert from 'node:assert/strict';
import { OFFSET, SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';
import {
  F, G, P, S, all, clip, drain, fadeIn, fadeOut, falling, filled, rig, rising, takeInto,
} from './virtual-mic-feed-rig.ts';

test('排着的采样放完了：末尾已经淡出；后面的采样到了，从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处淡入接着放', () => {
  const { driver, feed, faults } = rig();
  feed.begin('a', 1, 0);
  feed.audio('a', 1, filled(4800, 10000), 0);
  feed.pump(0);
  const tape: number[] = [];
  assert.equal(takeInto(driver, 9600, tape), S + 4800);
  assert.equal(tape[S + 4800 - F], fadeOut(10000, F));
  assert.equal(tape[S + 4800 - 1], fadeOut(10000, 1));
  assert.ok(falling(tape, S + 4800 - F, S + 4800));
  feed.audio('a', 1, filled(4800, 10000), 200);
  feed.pump(200);
  assert.ok(feed.end('a', 1));
  drain(driver, feed, tape);
  const back = S + 4800 + S;
  assert.equal(tape.length, back + 4800);
  assert.ok(all(tape, S + 4800, back, 0));
  assert.equal(tape[back], fadeIn(10000, 0));
  assert.ok(rising(tape, back, back + F));
  assert.ok(all(tape, back + F, back + 4800 - F, 10000));
  assert.equal(tape[back + 4800 - 1], fadeOut(10000, 1));
  assert.deepEqual(faults, []);
});

test('同一段接着送：末尾的淡出还在能改的范围里时去掉它直接接上；已有一部分不能改时让它放完，从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处淡入另起一节', () => {
  {
    const { driver, feed, faults } = rig();
    feed.begin('a', 1, 0);
    feed.audio('a', 1, filled(4800, 10000), 0);
    feed.pump(0);
    const tape: number[] = [];
    takeInto(driver, 960, tape);
    feed.audio('a', 1, filled(4800, 10000), 20);
    feed.pump(20);
    assert.ok(feed.end('a', 1));
    drain(driver, feed, tape);
    assert.equal(tape.length, S + 9600);
    assert.ok(all(tape, S + F, S + 9600 - F, 10000));
    assert.deepEqual(faults, []);
  }
  {
    const { driver, feed, faults } = rig();
    feed.begin('a', 1, 0);
    feed.audio('a', 1, filled(4800, 10000), 0);
    feed.pump(0);
    const tape: number[] = [];
    const read = P + 4800 - 100;
    takeInto(driver, read, tape);   // 末尾的淡出有一部分已经不能改，写位置还在能改的范围里
    feed.audio('a', 1, filled(4800, 10000), 100);
    feed.pump(100);
    assert.ok(feed.end('a', 1));
    drain(driver, feed, tape);
    const seam = S + 4800;
    const back = read + S;
    assert.equal(tape.length, back + 4800);
    assert.equal(tape[seam - F], fadeOut(10000, F));
    assert.ok(falling(tape, seam - F, seam));
    assert.equal(tape[seam - 1], fadeOut(10000, 1), '末尾的淡出照常放完');
    assert.ok(all(tape, seam, back, 0));
    assert.equal(tape[back], fadeIn(10000, 0));
    assert.ok(all(tape, back + F, back + 4800 - F, 10000));
    assert.equal(tape[back + 4800 - 1], fadeOut(10000, 1));
    assert.deepEqual(faults, []);
  }
});

test('同一段另起一节之后，别的使用方取消时重写的范围里有前一节末尾的淡出：淡出照常放完，不被截掉', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'b', 1, filled(SAMPLE_RATE, 1000));
  feed.begin('a', 1, 0);
  feed.audio('a', 1, filled(4800, 10000), 0);
  feed.pump(0);
  const tape: number[] = [];
  const read = P + 4800 - 100;
  takeInto(driver, read, tape);   // a 末尾的淡出有一部分已经不能改
  feed.audio('a', 1, filled(4800, 10000), 100);
  feed.pump(100);   // a 另起一节
  assert.ok(feed.cancel('b', 1));   // b 从能改的范围开头淡出，重写到 a 前一节的末尾之后
  assert.ok(feed.end('a', 1));
  drain(driver, feed, tape, 100);
  const safe = read + G;
  const seam = S + 4800;   // a 前一节的末尾
  const cut = safe + F;    // b 的截断处
  const back = read + S;   // a 另起的一节的开头
  for (let p = seam - F; p < seam; p++) {
    assert.equal(tape[p], fadeOut(10000, seam - p) + (p < safe ? 1000 : fadeOut(1000, cut - p)), `${p} 处`);
  }
  for (let p = seam; p < cut; p++) assert.equal(tape[p], fadeOut(1000, cut - p), `${p} 处`);
  assert.ok(all(tape, cut, back, 0));
  assert.equal(tape[back], fadeIn(10000, 0));
  assert.ok(all(tape, back + F, back + 4800 - F, 10000));
  assert.equal(tape.length, back + 4800);
  assert.deepEqual(faults, []);
});

test('同一段另起一节之后马上取消：截断处在中间的静音里，前一节末尾的淡出照常放完，这个使用方后面的段从截断处淡入接着放', () => {
  const { driver, feed, faults } = rig();
  feed.begin('a', 1, 0);
  feed.audio('a', 1, filled(4800, 10000), 0);
  feed.pump(0);
  const tape: number[] = [];
  const read = P + 4800 - 100;
  takeInto(driver, read, tape);
  feed.audio('a', 1, filled(4800, 10000), 100);
  feed.pump(100);   // 另起一节
  clip(feed, 'a', 2, filled(2000, -5000), 100);
  assert.ok(feed.cancel('a', 1));
  const seam = S + 4800;
  const cut = read + G + F;
  assert.ok(seam < cut && cut < read + S, '截断处在前一节的末尾和另起的一节之间');
  assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(cut + 2000), '后面的段马上接在截断处写出');
  assert.ok(feed.has('a', 1));
  drain(driver, feed, tape, 100);
  assert.equal(tape.length, cut + 2000);
  assert.equal(tape[seam - F], fadeOut(10000, F));
  assert.ok(falling(tape, seam - F, seam));
  assert.equal(tape[seam - 1], fadeOut(10000, 1));
  assert.ok(all(tape, seam, cut, 0));
  assert.equal(tape[cut], fadeIn(-5000, 0));
  assert.ok(all(tape, cut + F, cut + 2000 - F, -5000));
  assert.equal(tape[cut + 2000 - 1], fadeOut(-5000, 1));
  assert.equal(feed.busy, false);
  assert.deepEqual(faults, []);
});

test('一段写到一半另起了一条，还没放到那一条就取消：从那一条的开头截断，这个使用方后面的段从那里淡入、整段放出', () => {
  for (const queued of [true, false]) {
    const label = queued ? '后面的段已经排着' : '后面的段取消之后才开始';
    const { driver, feed, faults } = rig();
    feed.begin('a', 1, 0);
    feed.audio('a', 1, filled(2000, 1000), 0);
    if (queued) clip(feed, 'a', 2, filled(2000, 2000));
    feed.pump(0);   // 第 1 段 [S, S + 2000)
    const tape: number[] = [];
    const read = 4800;
    takeInto(driver, read, tape);   // 写位置落进不能改的范围，第 1 段还没送完
    feed.audio('a', 1, filled(2000, 1000), 100);
    feed.pump(100);   // 第 1 段从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处另起一条
    const from = read + S;
    assert.ok(read + G + F < from, label);
    assert.ok(feed.cancel('a', 1));   // 能改的范围开头 + FADE_SAMPLES 在这一条的开头之前
    if (!queued) clip(feed, 'a', 2, filled(2000, 2000), 100);
    drain(driver, feed, tape, 100);
    assert.equal(tape.length, from + 2000, label);
    assert.equal(tape[S + 2000 - 1], fadeOut(1000, 1), label);
    assert.ok(all(tape, S + 2000, from, 0), label);
    assert.equal(tape[from], fadeIn(2000, 0), `${label}：第 2 段开头淡入`);
    assert.ok(rising(tape, from, from + F), label);
    assert.ok(all(tape, from + F, from + 2000 - F, 2000), `${label}：第 2 段整段放出`);
    assert.equal(tape[from + 2000 - 1], fadeOut(2000, 1), label);
    assert.deepEqual(faults, [], label);
  }
});

test('没在写的使用方新的一段：第一个采样在读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处(70 毫秒)，之前是静音', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'a', 1, filled(1000, 500));
  const tape = drain(driver, feed);
  const read = Number(driver.read);
  assert.equal(read, S + 1000);
  assert.equal(feed.busy, false);
  clip(feed, 'a', 2, filled(2000, 1000));
  assert.equal(feed.pump(20).wrote, 2000);
  const first = read + (SAMPLE_RATE * 70) / 1000;
  assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(first + 2000));
  drain(driver, feed, tape, 40);
  assert.equal(tape.length, first + 2000);
  assert.ok(all(tape, read, first, 0));
  assert.equal(tape[first], fadeIn(1000, 0));
  assert.ok(all(tape, first + F, first + 2000 - F, 1000));
  assert.deepEqual(faults, []);
});
