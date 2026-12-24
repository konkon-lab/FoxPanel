import test from 'node:test';
import assert from 'node:assert/strict';
import { closeHandle, duplicateInto } from '../src/native/handles.ts';
import { copyBetween, createEvent, handOver, MappedMemory, openPeer, readRows, setEvent, waitAny, type Peer } from '../src/shared/xr-memory.ts';

// 本进程当作对方进程：交过去的句柄还在本进程的句柄表里
function self(): Peer {
  const peer = openPeer(process.pid);
  assert.ok(peer);
  return peer;
}

const probe = self();

// 句柄 h 在本进程里开着没有(能复制出来就是开着)
function isOpen(h: bigint): boolean {
  const copy = duplicateInto(probe.handle, h);
  if (copy !== null) closeHandle(copy);
  return copy !== null;
}

// 第 i 个字节的内容
const fill = (bytes: number): Uint8Array => Uint8Array.from({ length: bytes }, (_, i) => (i * 7 + 3) & 0xff);

test('原生内存之间的拷贝：按地址把一段的内容拷进另一段', () => {
  const from = MappedMemory.create(4096);
  const into = MappedMemory.create(4096);
  try {
    const data = fill(1000);
    from.write(100, data);
    copyBetween(into.address + 300n, from.address + 100n, data.length);
    copyBetween(into.address, from.address, 0);
    const got = new Uint8Array(data.length);
    into.read(300, got, got.length);
    assert.deepEqual(got, data);
    assert.equal(into.u32(0), 0);
  } finally {
    from.close();
    into.close();
  }
});

test('交出句柄：detach 解除映射后句柄交给对方，对方只读地读出各行像素，读完句柄已关', () => {
  const peer = self();
  try {
    const pitch = 24;
    const row = 16;
    const rows = 5;
    const mem = MappedMemory.create(pitch * rows);
    const data = fill(pitch * rows);
    mem.write(0, data);
    const handle = mem.detach();
    assert.throws(() => mem.detach());
    mem.close();
    assert.ok(isOpen(handle), 'detach 之后 close 不关句柄');
    const theirs = handOver(peer, handle);
    assert.ok(theirs);
    // 对方就是本进程，交过去的句柄值可能正是刚关掉的那个
    if (theirs !== handle) assert.equal(isOpen(handle), false, '本进程的句柄已随交出关掉');
    const tight = new Uint8Array(row * rows);
    readRows(theirs, { pitch, row, rows }, tight);
    for (let y = 0; y < rows; y++) assert.deepEqual(tight.subarray(y * row, (y + 1) * row), data.subarray(y * pitch, y * pitch + row), `第 ${y} 行`);
    assert.equal(isOpen(theirs), false, '读完时句柄已关');
  } finally {
    closeHandle(peer.handle);
  }
});

test('只读地读出：行距等于一行像素时整块拷；交来的句柄只能读，映射成可写的不成', () => {
  const peer = self();
  try {
    const mem = MappedMemory.create(64);
    const data = fill(64);
    mem.write(0, data);
    const copy = duplicateInto(peer.handle, mem.handle);
    assert.ok(copy);
    const theirs = handOver(peer, mem.detach());
    assert.ok(theirs);
    assert.throws(() => MappedMemory.open(theirs, 64), /MapViewOfFile/);
    const got = new Uint8Array(64);
    readRows(copy, { pitch: 16, row: 16, rows: 4 }, got);
    assert.deepEqual(got, data);
  } finally {
    closeHandle(peer.handle);
  }
});

test('只读地读出：缓冲放不下、句柄映射不了时抛出，句柄照样关掉', () => {
  const peer = self();
  try {
    const mem = MappedMemory.create(64);
    const theirs = handOver(peer, mem.detach());
    assert.ok(theirs);
    assert.throws(() => readRows(theirs, { pitch: 16, row: 16, rows: 4 }, new Uint8Array(63)), /放不下/);
    assert.equal(isOpen(theirs), false);
    const other = MappedMemory.create(64);
    const small = handOver(peer, other.detach());
    assert.ok(small);
    assert.throws(() => readRows(small, { pitch: 1 << 20, row: 16, rows: 4 }, new Uint8Array(64)), /MapViewOfFile/);
    assert.equal(isOpen(small), false);
  } finally {
    closeHandle(peer.handle);
  }
});

test('等待几个事件：有信号时返回它的序号，超时为 null，系统报告失败时拒绝', async () => {
  const events = [createEvent(), createEvent()];
  try {
    assert.ok(setEvent(events[1] ?? 0n));
    assert.equal(await waitAny(events, 5000), 1);
    assert.equal(await waitAny(events, 1), null);
  } finally {
    for (const h of events) closeHandle(h);
  }
  await assert.rejects(waitAny([0n], 5000), /WaitForMultipleObjects 失败/);
});

test('交出句柄失败时源句柄也已关掉', () => {
  const peer = self();
  const mem = MappedMemory.create(64);
  const handle = mem.detach();
  closeHandle(peer.handle);
  assert.equal(handOver(peer, handle), null);
  assert.equal(isOpen(handle), false);
});
