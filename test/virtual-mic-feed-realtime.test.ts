// 续写(src/main/virtual-mic/feed.ts)对按实时送的使用方：块与块直接接上、晚到、停顿后另起一条或一节、时钟比驱动慢时的余量，
// 和没送完的一段到期按送完了处理。
import test from 'node:test';
import assert from 'node:assert/strict';
import { DRY_LIMIT_MS } from '../src/main/virtual-mic/feed.ts';
import { SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';
import { F, G, P, S, all, fadeIn, fadeOut, falling, filled, rig, rising, seeded, takeInto } from './virtual-mic-feed-rig.ts';

const BLOCK = SAMPLE_RATE / 50;   // 按实时送的使用方一块的采样数(20 毫秒)
const LEVEL = 10_000;             // 按实时送的采样的值

// 按实时送的使用方：一块 BLOCK 个值为 LEVEL 的采样，第 k 块在 at(k) 毫秒到，到了马上续写；续写之后 20 毫秒没再续写时也续写一次；
// 驱动每 10 毫秒取 480 个。按 0.1 毫秒一步走，同一步里先收块、后取，最后一块到了之后再走 500 毫秒。
// 返回取到的采样、各块到时驱动的读位置、续写报过没赶上没有、驱动取空的次数
function realtime(count: number, at: (k: number) => number): {
  tape: number[]; reads: number[]; late: boolean; dry: number; faults: string[];
} {
  const { driver, feed, faults } = rig();
  assert.ok(feed.begin('s', 1, 0));
  const tape: number[] = [];
  const reads: number[] = [];
  let late = false;
  let next = 0;   // 下一次定时续写的步数
  const pump = (step: number): void => {
    late ||= feed.pump(step / 10).late;
    next = step + 200;
  };
  const steps = Math.ceil(at(count - 1) * 10) + 5000;
  for (let step = 0; step < steps; step++) {
    while (reads.length < count && at(reads.length) * 10 <= step) {
      reads.push(Number(driver.read));
      assert.equal(feed.audio('s', 1, filled(BLOCK, LEVEL), step / 10), 'ok');
      if (reads.length === count) assert.ok(feed.end('s', 1));
      pump(step);
    }
    if (step >= next) pump(step);
    if (step % 100 === 0) takeInto(driver, 480, tape);
  }
  assert.equal(feed.busy, false);
  return { tape, reads, late, dry: driver.dry, faults };
}

// tape 里从 from 起的 length 个是不断的一条：前后是静音，开头淡入、结尾淡出，中间都是 LEVEL(没有淡出又淡入的凹陷)
function steady(tape: readonly number[], from: number, length: number, label: string): void {
  assert.equal(tape[from - 1] ?? 0, 0, label);
  assert.equal(tape[from], fadeIn(LEVEL, 0), label);
  assert.ok(rising(tape, from, from + F), label);
  const dip = tape.slice(from + F, from + length - F).findIndex(v => v !== LEVEL);
  assert.equal(dip, -1, `${label}：${from + F + dip} 处有凹陷`);
  assert.ok(falling(tape, from + length - F, from + length), label);
  assert.equal(tape[from + length - 1], fadeOut(LEVEL, 1), label);
  assert.equal(tape[from + length] ?? 0, 0, label);
}

test('按实时送的使用方(20 毫秒一块，到了马上续写，驱动 10 毫秒取一包)：从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处起放，之后块与块直接接上，没有淡出又淡入', () => {
  const count = 150;   // 3 秒
  const { tape, reads, late, dry, faults } = realtime(count, k => k * 20);
  assert.equal(reads[0], 0);
  steady(tape, S, count * BLOCK, '按时');
  assert.equal(tape.length, S + count * BLOCK);
  assert.equal(late, false);
  assert.equal(dry, 1, '只在放完时取空');
  assert.deepEqual(faults, []);
});

test('按实时送的使用方，第一块之后的各块晚到 0 到 20 毫秒：块与块仍然直接接上', () => {
  const count = 150;
  const lags: [string, (k: number) => number][] = [
    ['都晚 20 毫秒', () => 20],
    ['单数块晚 20 毫秒', k => (k % 2) * 20],
    ['单数块晚 2 毫秒', k => (k % 2) * 2],
  ];
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const random = seeded(seed);
    const lag = Array.from({ length: count }, () => random() * 20);
    lags.push([`随机，种子 ${seed}`, k => lag[k] ?? 0]);
  }
  for (const [label, lag] of lags) {
    const { tape, late, dry, faults } = realtime(count, k => k * 20 + (k === 0 ? 0 : lag(k)));
    steady(tape, S, count * BLOCK, label);
    assert.equal(tape.length, S + count * BLOCK, label);
    assert.equal(late, false, label);
    assert.equal(dry, 1, label);
    assert.deepEqual(faults, [], label);
  }
});

test('按实时送的使用方停得比余量久：写出的一条末尾淡出；下一块到时从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处淡入另起一条，之后照样直接接上', () => {
  const count = 100;
  const stop = 50;   // 从这一块起都晚到
  for (const [pause, ranDry] of [[50, false], [100, true]] as const) {
    const label = `停 ${pause} 毫秒`;
    const { tape, reads, late, dry, faults } = realtime(count, k => k * 20 + (k >= stop ? pause : 0));
    const back = (reads[stop] ?? 0) + S;
    if (ranDry) assert.equal(reads[stop], S + stop * BLOCK, `${label}：前一条都取走了`);
    else assert.ok((reads[stop] ?? 0) < S + stop * BLOCK, `${label}：前一条还没取完`);
    steady(tape, S, stop * BLOCK, label);
    assert.ok(back > S + stop * BLOCK && all(tape, S + stop * BLOCK, back, 0), label);
    steady(tape, back, (count - stop) * BLOCK, label);
    assert.equal(tape.length, back + (count - stop) * BLOCK, label);
    assert.equal(late, false, `${label}：使用方停了不算续写没赶上`);
    assert.equal(dry, ranDry ? 2 : 1, label);
    assert.deepEqual(faults, [], label);
  }
});

test('按实时送的使用方停了 32.5 到 40 毫秒：写位置还在能改的范围里，末尾的淡出已有一部分不能改；下一块到时让淡出放完，从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处淡入另起一节，只断这一次，之后块与块直接接上', () => {
  const count = 100;
  const stop = 50;   // 从这一块起都晚到
  for (const pause of [32.5, 35, 37.5, 40]) {
    const label = `停 ${pause} 毫秒`;
    const { tape, reads, late, dry, faults } = realtime(count, k => k * 20 + (k >= stop ? pause : 0));
    const end = S + stop * BLOCK;   // 前一节的末尾
    const safe = (reads[stop] ?? 0) + G;
    assert.ok(safe <= end && end - F < safe, `${label}：写位置在能改的范围里，末尾的淡出已有一部分不能改`);
    const back = safe + P;
    steady(tape, S, stop * BLOCK, label);
    assert.ok(all(tape, end, back, 0), label);
    steady(tape, back, (count - stop) * BLOCK, label);
    assert.equal(tape.length, back + (count - stop) * BLOCK, label);
    assert.equal(late, false, label);
    assert.equal(dry, 1, label);
    assert.deepEqual(faults, [], label);
  }
});

// tape 里一条条不断的声音(前后是静音)：各条的开头和长度
function stretches(tape: readonly number[]): { from: number; length: number }[] {
  const found: { from: number; length: number }[] = [];
  for (let i = 0; i < tape.length; i++) {
    if ((tape[i] ?? 0) === 0) continue;
    const from = i;
    while ((tape[i] ?? 0) !== 0) i++;
    found.push({ from, length: i - from });
  }
  return found;
}

test('按实时送的使用方时钟比驱动慢：余量用完时让末尾的淡出放完，从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处淡入另起一节，重新领先这么多；其余块与块直接接上，没有块缝上的凹陷', () => {
  const drifts: [string, number, (k: number) => number, number][] = [
    // 第 0 块按时，之后各块已经晚了 28 毫秒(按时开始、慢 100 ppm 走了 280 秒的样子)，再走 60 秒
    ['慢 100 ppm', 3000, k => (k === 0 ? 0 : 28 + k * 20 * (1 + 100e-6)), 1],
    ['慢 1000 ppm，走两分钟', 6000, k => k * 20 * (1 + 1000e-6), 3],
  ];
  for (const [label, count, at, restarts] of drifts) {
    const { tape, late, dry, faults } = realtime(count, at);
    const parts = stretches(tape);
    for (const part of parts) steady(tape, part.from, part.length, label);
    assert.equal(parts.length - 1, restarts, `${label}：另起的次数`);
    for (let i = 1; i < parts.length; i++) {
      const prev = parts[i - 1] ?? { from: 0, length: 0 };
      const gap = (parts[i]?.from ?? 0) - (prev.from + prev.length);
      assert.ok(gap > 0 && gap <= P, `${label}：第 ${i} 次另起前静音 ${gap} 个采样`);
    }
    assert.equal(parts.reduce((sum, part) => sum + part.length, 0), count * BLOCK, `${label}：送的都放出`);
    assert.equal(late, false, label);
    assert.equal(dry, 1, label);
    assert.deepEqual(faults, [], label);
  }
});

test('没送完的一段：排着的采样写完后 DRY_LIMIT_MS 没有新的按送完了处理，从写完时算；排在后面的段不算', () => {
  {
    const { feed } = rig();
    feed.begin('a', 1, 0);
    assert.equal(feed.audio('a', 1, filled(SAMPLE_RATE * 30, 1), 0), 'ok');
    feed.pump(0);
    feed.pump(12_000);
    assert.equal(feed.audio('a', 1, filled(100, 1), 12_000), 'ok', '30 秒排着，12 秒后再送');
  }
  {
    const { driver, feed, faults } = rig();
    feed.begin('a', 1, 0);
    feed.audio('a', 1, filled(SAMPLE_RATE * 2, 1), 0);
    let ranOut = -1;
    for (let now = 0; now <= 4000; now += 20) {
      if (feed.pump(now).wrote > 0) ranOut = now;
      driver.take(960);
    }
    assert.ok(ranOut > 1000);
    feed.pump(DRY_LIMIT_MS + 1000);
    assert.equal(feed.audio('a', 1, new Int16Array(0), DRY_LIMIT_MS + 1000), 'ok', '离最后一次收到采样已过了 DRY_LIMIT_MS');
    feed.pump(ranOut + DRY_LIMIT_MS - 1);
    assert.equal(feed.audio('a', 1, new Int16Array(0), ranOut + DRY_LIMIT_MS - 1), 'ok');
    feed.pump(ranOut + DRY_LIMIT_MS);
    assert.equal(feed.has('a', 1), false, '到期按送完了处理，写出的都取走了');
    assert.equal(feed.busy, false);
    assert.deepEqual(faults, []);
  }
  {
    const { feed } = rig();
    feed.begin('a', 1, 1000);
    feed.begin('b', 1, 0);
    feed.audio('b', 1, filled(SAMPLE_RATE * 60, 1), 0);
    feed.begin('b', 2, 0);
    feed.pump(1000 + DRY_LIMIT_MS - 1);
    assert.equal(feed.audio('a', 1, new Int16Array(0), 0), 'ok');
    feed.pump(1000 + DRY_LIMIT_MS);
    assert.equal(feed.has('a', 1), false, '开始后一直没有采样，从开始时算');
    feed.pump(100_000);
    assert.equal(feed.audio('b', 2, filled(10, 1), 100_000), 'ok', '排在没写完的段后面不算');
  }
  {
    const { driver, feed, faults } = rig();
    feed.begin('b', 1, 0);
    feed.audio('b', 1, filled(SAMPLE_RATE * 32, 1), 0);
    assert.ok(feed.end('b', 1));
    feed.begin('b', 2, 0);
    for (let now = 0; now <= 33_000; now += 100) {
      feed.pump(now);
      driver.take(4800);
    }
    assert.equal(feed.audio('b', 2, filled(10, 1), 33_000), 'ok', '前一段写完时才开始算，不从开始时算');
    assert.deepEqual(faults, []);
  }
  {
    const { feed } = rig();
    feed.begin('a', 1, 0);
    feed.audio('a', 1, filled(4800, 1), 0);
    feed.pump(0);
    feed.pump(DRY_LIMIT_MS);
    assert.ok(feed.has('a', 1), '写出的还没取走');
    assert.equal(feed.audio('a', 1, filled(10, 1), DRY_LIMIT_MS), 'ended');
    assert.equal(feed.end('a', 1), false);
  }
});
