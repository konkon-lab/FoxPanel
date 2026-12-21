// 虚拟麦克风共享内存的头部：固定字段的核对，读出驱动发布的状态。
import test from 'node:test';
import assert from 'node:assert/strict';
import { headerProblem, OFFSET, readDriverState } from '../src/main/virtual-mic/layout.ts';
import { FakeDriver } from './virtual-mic-helpers.ts';

test('头部的固定字段：对的时候没有问题，标记不对时报出来', () => {
  const driver = new FakeDriver();
  assert.equal(headerProblem(driver.mem), null);
  driver.mem.setU32(OFFSET.magic, 1);
  assert.match(headerProblem(driver.mem) ?? '', /magic/);
});

test('读驱动的状态：sequence 是奇数、或前后两次不同时都不算，读到同一时刻的才给出', () => {
  const driver = new FakeDriver();
  assert.deepEqual(readDriverState(driver.mem), { capturing: true, packetSamples: 480, dryCount: 0, readCount: 0n, readTime: 0n });
  driver.mem.setU32(OFFSET.sequence, 7);
  assert.equal(readDriverState(driver.mem), null);
  // 第一次读 sequence 之后驱动改了一次：前后两次不同，这一回不算；之后每次都在变，试满次数也读不到
  const mem = driver.mem;
  let reads = 0;
  const moving = { ...mem, size: mem.size, u16: (o: number) => mem.u16(o), u64: (o: number) => mem.u64(o),
    u32: (o: number) => (o === OFFSET.sequence ? 2 * ++reads : mem.u32(o)), setU32: () => undefined, setU64: () => undefined, put: () => undefined };
  assert.equal(readDriverState(moving, 3), null);
  assert.equal(reads, 6);
});
