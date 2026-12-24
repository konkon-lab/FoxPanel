import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeHeap } from '../src/xr/fake.ts';
import { FakeIpc } from './xr-runtime-helpers.ts';

test('假的原生内存：拷贝的两头都要映射着、在范围里，只读的块不能写', () => {
  const heap = new FakeHeap();
  const from = heap.map(Uint8Array.from([1, 2, 3, 4]), true);
  const data = new Uint8Array(4);
  const into = heap.map(data, false);
  heap.copy(into, 1, from, 2, 2);
  assert.deepEqual([...data], [0, 3, 4, 0]);
  assert.throws(() => heap.copy(into, 3, from, 0, 2), /超出/);
  assert.throws(() => heap.copy(into, 0, from, 3, 2), /超出/);
  assert.throws(() => heap.copy(from, 0, into, 0, 1), /只读/);
  heap.unmap(from);
  assert.throws(() => heap.copy(into, 0, from, 0, 1), /没映射/);
  assert.throws(() => heap.unmap(from));
  assert.equal(heap.mapped, 1);
});

test('假的句柄表：没开着的句柄不能用，关两次抛出', () => {
  const ipc = new FakeIpc();
  ipc.processes.set(7, 1n);
  const peer = ipc.peer(7) ?? assert.fail('没有进程');
  const event = ipc.event();
  ipc.close(event);
  assert.throws(() => ipc.close(event), /没开着/);
  assert.throws(() => ipc.duplicate(peer, event), /没开着/);
  const segment = ipc.segment(64);
  const copy = ipc.duplicate(peer, segment.handle) ?? assert.fail('没复制进去');
  assert.equal(ipc.memoryOf(7, copy), segment.mem);
  ipc.closeIn(peer, copy);
  assert.throws(() => ipc.closeIn(peer, copy), /没开着/);
  segment.close();
  assert.throws(() => segment.close(), /没开着/);
  assert.deepEqual([ipc.open(), ipc.open(7)], [[peer.handle], []]);
});

test('假的图像段：交出句柄后本进程里就没有了，失败时也一样；交过去的内容对方读得到', () => {
  const ipc = new FakeIpc();
  ipc.processes.set(7, 1n);
  const peer = ipc.peer(7) ?? assert.fail('没有进程');
  const section = ipc.section(8);
  const pixels = ipc.heap.map(Uint8Array.from([9, 8, 7, 6, 5, 4, 3, 2]), true);
  ipc.copy(section.block, 0, pixels, 0, 8);
  const handle = section.detach();
  assert.throws(() => ipc.copy(section.block, 0, pixels, 0, 8), /没映射/);
  assert.throws(() => section.detach());
  section.close();
  assert.deepEqual(ipc.openOf('section'), [handle]);
  const theirs = ipc.handOver(peer, handle) ?? assert.fail('没交过去');
  assert.deepEqual(ipc.openOf('section'), []);
  assert.throws(() => ipc.handOver(peer, handle), /没开着/);
  assert.deepEqual([...ipc.bytesOf(7, theirs)], [9, 8, 7, 6, 5, 4, 3, 2]);
  ipc.closeAt(7, theirs);
  assert.throws(() => ipc.closeAt(7, theirs), /没开着/);

  ipc.refuse = true;
  const lost = ipc.section(8).detach();
  assert.equal(ipc.handOver(peer, lost), null);
  assert.deepEqual([ipc.openOf('section'), ipc.open(7)], [[], []]);

  const unused = ipc.section(8);
  unused.close();
  unused.close();
  assert.deepEqual(ipc.openOf('section'), []);
  assert.equal(ipc.heap.mapped, 1);
});
