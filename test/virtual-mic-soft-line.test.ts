// 软件线(src/main/virtual-mic/soft-line.ts)：头部合布局，续写(Feed)写进去的采样按先后取出，取不够的补静音，
// 读位置只按取到的前进，取满过之后取不满算一次取空，绕回，丢掉还没取走的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { FADE_SAMPLES, Feed, GUARD_SAMPLES, PREROLL_SAMPLES } from '../src/main/virtual-mic/feed.ts';
import { headerProblem, OFFSET, readDriverState, RING_SAMPLES } from '../src/main/virtual-mic/layout.ts';
import { PACKET_SAMPLES, SoftLine } from '../src/main/virtual-mic/soft-line.ts';

const filled = (n: number, v: number): Int16Array => new Int16Array(n).fill(v);

// 接上一条软件线的 Feed
function rig(): { line: SoftLine; feed: Feed } {
  const line = new SoftLine();
  const feed = new Feed();
  feed.attach(line, 7);
  return { line, feed };
}

// 反复续写、取走 480 个，直到没有段了又没有可取的；取到的(含补的静音)接在 tape 后面
function drain(line: SoftLine, feed: Feed, tape: number[]): void {
  for (let i = 0; i < 10_000; i++) {
    feed.pump(0);
    if (!feed.busy && line.pending === 0) return;
    tape.push(...line.take(480));
  }
  assert.fail('没放完');
}

test('头部合布局：固定字段对得上，一包 10 毫秒，capturing 一直为真，读得到同一时刻的状态', () => {
  const line = new SoftLine();
  assert.equal(headerProblem(line), null);
  assert.deepEqual(readDriverState(line), { capturing: true, packetSamples: PACKET_SAMPLES, dryCount: 0, readCount: 0n, readTime: 0n });
  assert.equal(PACKET_SAMPLES, 480);
});

test('续写写进去的一段按先后取出：从读位置之后 GUARD_SAMPLES + PREROLL_SAMPLES 处开始，开头淡入、结尾淡出，中间原样', () => {
  const { line, feed } = rig();
  assert.equal(line.u32(OFFSET.writerPid), 7);
  assert.equal(feed.begin('a', 1, 0), true);
  assert.equal(feed.audio('a', 1, filled(4800, 1000), 0), 'ok');
  feed.end('a', 1);
  const tape: number[] = [];
  drain(line, feed, tape);
  const start = tape.findIndex(v => v !== 0);
  const last = tape.findLastIndex(v => v !== 0);
  assert.equal(start, GUARD_SAMPLES + PREROLL_SAMPLES);
  assert.equal(last + 1 - start, 4800);
  assert.ok(tape.slice(start + FADE_SAMPLES, last + 1 - FADE_SAMPLES).every(v => v === 1000));
  assert.ok((tape[start] ?? 0) < 1000 && (tape[last] ?? 0) < 1000);
});

test('取不够的补静音，读位置只按取到的前进；取满过之后取不满算一次取空，一直取不满不再加', () => {
  const { line, feed } = rig();
  feed.begin('a', 1, 0);
  feed.audio('a', 1, filled(2000, 500), 0);
  feed.end('a', 1);
  feed.pump(0);
  const written = line.pending;
  assert.ok(written > 480);
  assert.equal(line.take(480).length, 480);
  assert.equal(line.u64(OFFSET.readCount), 480n);
  assert.equal(line.u32(OFFSET.dryCount), 0);
  const rest = line.take(written);
  assert.equal(rest.length, written);
  assert.equal(line.u64(OFFSET.readCount), BigInt(written));
  assert.ok(rest.slice(written - 480).every(v => v === 0), '不够的是静音');
  assert.equal(line.u32(OFFSET.dryCount), 1);
  line.take(480);
  line.take(480);
  assert.equal(line.u32(OFFSET.dryCount), 1);
  assert.equal(line.u64(OFFSET.readCount), BigInt(written));
});

test('一直没取满过时取不满不算取空', () => {
  const line = new SoftLine();
  assert.ok(line.take(480).every(v => v === 0));
  assert.equal(line.u32(OFFSET.dryCount), 0);
  assert.equal(line.u64(OFFSET.readCount), 0n);
});

test('写到环形缓冲末尾时绕回开头，取出的仍是写进去的', () => {
  const { line, feed } = rig();
  const tape: number[] = [];
  const total = RING_SAMPLES + 48_000;
  feed.begin('a', 1, 0);
  for (let sent = 0; sent < total; sent += 24_000) {
    assert.equal(feed.audio('a', 1, filled(24_000, 700), 0), 'ok');
    for (let i = 0; i < 50; i++) {
      feed.pump(0);
      tape.push(...line.take(480));
    }
  }
  feed.end('a', 1);
  drain(line, feed, tape);
  assert.ok(line.u64(OFFSET.readCount) > BigInt(RING_SAMPLES), '读位置过了一圈');
  assert.equal(tape.filter(v => v === 700).length >= Math.ceil(total / 24_000) * 24_000 - 2 * FADE_SAMPLES, true);
  assert.ok(tape.every(v => v >= 0 && v <= 700));
});

test('skip 丢掉还没取走的：读位置跳到写位置，之后取到的是静音，不算取空', () => {
  const { line, feed } = rig();
  feed.begin('a', 1, 0);
  feed.audio('a', 1, filled(4800, 900), 0);
  feed.pump(0);
  assert.ok(line.pending > 0);
  line.take(480);
  line.skip();
  assert.equal(line.pending, 0);
  assert.equal(line.u64(OFFSET.readCount), line.u64(OFFSET.writeCount));
  assert.ok(line.take(480).every(v => v === 0));
  assert.equal(line.u32(OFFSET.dryCount), 0);
});
