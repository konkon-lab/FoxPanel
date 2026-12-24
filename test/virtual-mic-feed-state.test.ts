// 续写(src/main/virtual-mic/feed.ts)的写位置和状态：写位置不低于读位置、环形缓冲的绕回、没有程序在录和没接上共享内存时丢弃、
// 续写没赶上(late)的判断和取消对它的影响。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Feed } from '../src/main/virtual-mic/feed.ts';
import { OFFSET, RING_SAMPLES, SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';
import { A, G, F, P, S, filled, fadeIn, fadeOut, rig, takeInto, drain, clip, all } from './virtual-mic-feed-rig.ts';

test('写位置不低于读位置：取消的一段写出的都已不能改时不动；取消时最多降到读位置之后 GUARD_SAMPLES + FADE_SAMPLES', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'a', 1, filled(8000, 8000));
  feed.pump(0);
  const tape: number[] = [];
  takeInto(driver, P + 9000, tape);
  assert.ok(feed.cancel('a', 1));
  assert.equal(driver.mem.u64(OFFSET.writeCount), BigInt(S + 8000));
  drain(driver, feed, tape);
  assert.equal(tape.length, S + 8000);
  assert.equal(tape[S + 8000 - 1], fadeOut(8000, 1));
  clip(feed, 'b', 1, filled(8000, 8000));
  feed.pump(0);
  assert.ok(feed.cancel('b', 1));   // 整段都在能改的范围里：去掉
  assert.equal(feed.has('b', 1), false);
  assert.equal(driver.mem.u64(OFFSET.writeCount) - driver.read, BigInt(G + F));
  assert.ok(driver.mem.u64(OFFSET.writeCount) >= driver.read);
  assert.deepEqual(faults, []);
});

test('写到环形缓冲末尾时绕回开头：原样、混音和取消后重写都一样', () => {
  {
    const start = BigInt(RING_SAMPLES - 2000 - P);   // 这一段跨过环形缓冲的末尾
    const { driver, feed, faults } = rig(start);
    const pcm = new Int16Array(F * 4);
    for (let i = 0; i < pcm.length; i++) pcm[i] = 1000 + (i % 7);
    clip(feed, 'a', 1, pcm);
    const tape = drain(driver, feed);
    assert.equal(tape.length, S + pcm.length);
    assert.deepEqual(tape.slice(S + F, S + pcm.length - F), [...pcm.subarray(F, pcm.length - F)]);
    assert.equal(driver.mem.u64(OFFSET.writeCount), start + BigInt(S + pcm.length));
    assert.deepEqual(faults, []);
  }
  {
    const start = BigInt(RING_SAMPLES - 3000 - P);
    const { driver, feed, faults } = rig(start);
    clip(feed, 'bed', 1, filled(SAMPLE_RATE, 1000));
    clip(feed, 'a', 1, filled(8000, 2000));
    feed.pump(0);
    const tape: number[] = [];
    const read = P + 1000;
    takeInto(driver, read, tape);
    assert.ok(feed.cancel('a', 1));   // 重写的范围跨过环形缓冲的末尾
    drain(driver, feed, tape);
    assert.equal(tape.length, S + SAMPLE_RATE);
    assert.ok(all(tape, S + F, read + G, 3000));
    assert.ok(all(tape, read + G + F, S + SAMPLE_RATE - F, 1000));
    assert.deepEqual(faults, []);
  }
});

test('没有程序在录时丢掉排着的声音、报出个数，写出过的作废；开始录音后不补放，没送完的一段淡入接着放', () => {
  {
    const { driver, feed, faults } = rig();
    driver.stop();
    feed.begin('a', 1, 0);
    feed.audio('a', 1, filled(2000, 1000), 0);
    assert.deepEqual(feed.pump(0), { wrote: 0, dropped: 2000, late: false });
    assert.equal(feed.capturing, false);
    assert.ok(feed.has('a', 1));
    assert.ok(feed.end('a', 1));
    assert.equal(feed.busy, false);
    driver.start();
    assert.deepEqual(feed.pump(20), { wrote: 0, dropped: 0, late: false });
    assert.equal(feed.capturing, true);
    assert.deepEqual(faults, []);
  }
  {
    const { driver, feed, faults } = rig();
    clip(feed, 'done', 1, filled(4000, 500));
    feed.begin('a', 1, 0);
    feed.audio('a', 1, filled(20_000, 1000), 0);
    assert.equal(feed.pump(0).wrote, 4000 + A - S);
    driver.take(3000);
    driver.stop();
    assert.deepEqual(feed.pump(20), { wrote: 0, dropped: 20_000 - (A - S), late: false });
    assert.equal(feed.capturing, false);
    assert.equal(feed.has('done', 1), false, '写完了的段作废');
    assert.ok(feed.has('a', 1));
    driver.start();
    assert.equal(driver.read, BigInt(A), '录音开始时驱动丢掉此前写入的');
    feed.audio('a', 1, filled(4800, 1000), 40);
    assert.ok(feed.end('a', 1));
    const tape = drain(driver, feed);
    assert.equal(tape.length, S + 4800);
    assert.ok(all(tape, 0, S, 0));
    assert.equal(tape[S], fadeIn(1000, 0));
    assert.deepEqual(faults, []);
  }
});

test('没接上共享内存时丢掉排着的声音；取消没写出过的一段时马上去掉', () => {
  const feed = new Feed();
  feed.attach(null, 1);
  feed.begin('a', 1, 0);
  feed.audio('a', 1, filled(300, 1), 0);
  feed.end('a', 1);
  assert.deepEqual(feed.pump(0), { wrote: 0, dropped: 300, late: false });
  assert.equal(feed.busy, false);
  assert.ok(feed.begin('b', 1, 0));
  feed.audio('b', 1, filled(300, 1), 0);
  assert.ok(feed.cancel('b', 1));
  assert.equal(feed.has('b', 1), false);
  assert.equal(feed.busy, false);
});

test('上次续写时还有该写的声音写不下、之后驱动取空过，算续写没赶上；只报一次，自然放完的取空不算', () => {
  const { driver, feed, faults } = rig();
  clip(feed, 'a', 1, filled(SAMPLE_RATE, 100));
  feed.pump(0);
  driver.take(480);
  driver.take(A);   // 取满一次之后取不满：取空了一次
  assert.equal(driver.dry, 1);
  assert.equal(feed.pump(0).late, true);
  assert.equal(feed.pump(0).late, false, '只报一次');
  for (let round = 0; driver.dry < 2 && round < 200; round++) {
    assert.equal(feed.pump(0).late, false);
    driver.take(960);
  }
  assert.equal(driver.dry, 2, '放完，最后又取空一次');
  assert.ok(feed.busy, '放完的段还没去掉');
  assert.equal(feed.pump(0).late, false, '自然放完的取空不算');
  assert.deepEqual(faults, []);
});

test('取消时按那一刻重新判断有没有写不下的：取消之后放完的取空不算；取消之前已经没赶上的，下次续写报一次', () => {
  {
    const { driver, feed, faults } = rig();
    clip(feed, 'a', 1, filled(SAMPLE_RATE, 100));
    feed.pump(0);   // 写不下
    driver.take(P + 480);
    assert.ok(feed.cancel('a', 1));
    driver.take(G + F + 480);   // 淡出放完就取空
    assert.equal(driver.dry, 1);
    assert.equal(feed.pump(20).late, false, '取消了的一段写出的放完');
    assert.deepEqual(faults, []);
  }
  {
    const { driver, feed, faults } = rig();
    clip(feed, 'a', 1, filled(A - S, 100));
    clip(feed, 'a', 2, filled(1000, 100));
    feed.pump(0);   // 第 1 段正好写到领先量，第 2 段一个都没写出：写不下
    driver.take(480);
    assert.ok(feed.cancel('a', 2));
    assert.equal(feed.has('a', 2), false);
    driver.take(A);
    assert.equal(driver.dry, 1);
    assert.equal(feed.pump(20).late, false, '取消的是没写出过的一段');
    assert.deepEqual(faults, []);
  }
  {
    const { driver, feed, faults } = rig();
    clip(feed, 'a', 1, filled(SAMPLE_RATE, 100));
    feed.pump(0);   // 写不下
    driver.take(480);
    driver.take(A);   // 续写没跟上，取空了一次
    assert.equal(driver.dry, 1);
    assert.ok(feed.cancel('a', 1));
    assert.equal(feed.pump(20).late, true, '取消之前的取空');
    assert.equal(feed.pump(40).late, false, '只报一次');
    assert.deepEqual(faults, []);
  }
  {
    const { driver, feed, faults } = rig();
    clip(feed, 'a', 1, filled(1000, 100));
    feed.pump(0);   // 都写下了
    driver.take(480);
    driver.take(A);   // 自然放完，取空一次
    assert.equal(driver.dry, 1);
    clip(feed, 'a', 2, filled(SAMPLE_RATE, 100));
    assert.ok(feed.begin('a', 3, 0));
    assert.ok(feed.cancel('a', 3));   // 取消时把第 2 段写到领先量，写不下
    assert.equal(driver.mem.u64(OFFSET.writeCount) - driver.read, BigInt(A));
    assert.equal(feed.pump(20).late, false, '取空在取消之前，那时没有写不下的');
    assert.deepEqual(faults, []);
  }
  {
    const { driver, feed, faults } = rig();
    feed.begin('b', 1, 0);
    feed.audio('b', 1, filled(SAMPLE_RATE, 100), 0);
    feed.pump(0);   // b 写不下
    driver.stop();
    feed.pump(20);   // 没有程序在录：b 排着的丢掉
    driver.start();
    clip(feed, 'a', 1, filled(1000, 100));
    assert.ok(feed.begin('a', 2, 0));
    assert.ok(feed.cancel('a', 2));   // 只写 a
    driver.take(480);
    driver.take(A);   // a 放完，取空一次
    assert.equal(driver.dry, 1);
    assert.equal(feed.pump(40).late, false, 'b 排着的已经丢掉');
    assert.deepEqual(faults, []);
  }
});
