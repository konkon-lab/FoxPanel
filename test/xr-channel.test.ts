import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  BufferMemory, checkHeader, COMMANDS_BYTES, EVENTS_BYTES, EYE_SLOT_BYTES, EyeArea, heartbeatOf, beat, layout, Ring, Slot, SNAPSHOT_MAX, writeHeader,
} from '../src/shared/xr-channel.ts';
import {
  BadMessage, decodeCommand, decodeDesired, decodeFrame, decodeIncoming, encodeCommand, encodeDesired, encodeFrame, encodeIncoming, type XrCommand, type XrIncoming,
} from '../src/shared/xr-codec.ts';
import type { XrFrame, XrLayer } from '@konkon-lab/foxpanel-sdk';

const bytes = (n: number, fill = 1): Uint8Array => new Uint8Array(n).fill(fill);

test('通道的布局：各区按缓存行对齐、互不重叠，大图区只在要眼睛图像时有', () => {
  const plain = layout(false);
  const eyes = layout(true);
  assert.equal(plain.eye, -1);
  assert.ok(eyes.eye > 0 && eyes.size > plain.size + 3 * EYE_SLOT_BYTES);
  const starts = [plain.header, plain.heartbeat, plain.snapshot, plain.desired, plain.events, plain.commands];
  for (const s of starts) assert.equal(s % 64, 0);
  assert.ok(starts.every((s, i) => i === 0 || s > (starts[i - 1] ?? 0)));
  assert.ok(plain.commands + COMMANDS_BYTES < plain.size);
  const mem = new BufferMemory(plain.size);
  writeHeader(mem, plain);
  assert.deepEqual(checkHeader(mem, false), plain);
  assert.throws(() => checkHeader(mem, true));
});

test('单槽：读到最新写的一份；没写过、写到一半、读的时候被改都读不到', () => {
  const at = layout(false);
  const mem = new BufferMemory(at.size);
  const slot = new Slot(mem, at.snapshot, SNAPSHOT_MAX);
  const reader = new Slot(mem, at.snapshot, SNAPSHOT_MAX);
  const buf = { bytes: new Uint8Array(4) };
  assert.equal(reader.take(buf), null);
  slot.put(Uint8Array.of(1, 2, 3));
  slot.put(Uint8Array.of(4, 5, 6, 7, 8));
  const got = reader.take(buf);
  assert.deepEqual([...(got?.data ?? [])], [4, 5, 6, 7, 8]);
  assert.equal(got?.seq, 4);
  mem.setU32(at.snapshot, 5);   // 写到一半
  assert.equal(reader.take(buf), null);
  mem.setU32(at.snapshot, 4);
  // 读的时候被改：拷数据时序号变了
  const torn = new BufferMemory(at.size);
  const s2 = new Slot(torn, at.snapshot, SNAPSHOT_MAX);
  s2.put(Uint8Array.of(9));
  const read = torn.read.bind(torn);
  torn.read = (offset, into, length) => { read(offset, into, length); if (length === 1) torn.setU32(at.snapshot, 6); };
  assert.equal(new Slot(torn, at.snapshot, SNAPSHOT_MAX).take(buf), null);
  assert.throws(() => slot.put(new Uint8Array(SNAPSHOT_MAX + 1)));
});

test('环形队列：按顺序读出、回绕、放不下时拒绝而不覆盖', () => {
  const at = layout(false);
  const mem = new BufferMemory(at.size);
  const w = new Ring(mem, at.events, EVENTS_BYTES);
  const r = new Ring(mem, at.events, EVENTS_BYTES);
  const buf = { bytes: new Uint8Array(16) };
  const seen: number[] = [];
  for (let round = 0; round < 40; round++) {
    for (let i = 0; i < 7; i++) assert.ok(w.push(bytes(10_000 + i, (round * 7 + i) % 251)));
    r.drain(buf, rec => seen.push(rec[0] ?? -1, rec.length));
  }
  assert.equal(seen.length, 40 * 7 * 2);
  for (let k = 0; k < 40 * 7; k++) {
    assert.equal(seen[2 * k], k % 251);
    assert.equal(seen[2 * k + 1], 10_000 + (k % 7));
  }
  // 不读时写满
  let n = 0;
  while (w.push(bytes(1000))) n++;
  assert.ok(n > 200 && n < 262);
  assert.ok(r.pending);
  assert.equal(r.drain(buf, () => undefined), n);
  assert.equal(r.pending, false);
  assert.equal(w.push(new Uint8Array(EVENTS_BYTES)), false);
});

test('环形队列：长度被改坏时丢掉剩下的并报告', () => {
  const at = layout(false);
  const mem = new BufferMemory(at.size);
  const ring = new Ring(mem, at.commands, COMMANDS_BYTES);
  ring.push(bytes(8));
  mem.setU32(at.commands + 128, 0x7fffffff);
  assert.equal(ring.drain({ bytes: new Uint8Array(8) }, () => assert.fail()), -1);
  assert.equal(ring.pending, false);
});

test('心跳：组件写、运行时读', () => {
  const at = layout(false);
  const mem = new BufferMemory(at.size);
  beat(mem, at, 1234.7);
  assert.equal(heartbeatOf(mem, at), 1234);
  beat(mem, at, 2 ** 32 + 5);
  assert.equal(heartbeatOf(mem, at), 5);
});

test('大图区：生产者不写被占用的槽、最新的槽和还没读完的槽；读的时候被改写就不要这一份', () => {
  const at = layout(true);
  const mem = new BufferMemory(at.size);
  const producer = new EyeArea(mem, at);
  const consumer = new EyeArea(mem, at);
  const write = (fill: number, length: number) => (offset: number): void => mem.write(offset, bytes(length, fill));
  const a = producer.publish(16, write(7, 16));
  assert.ok(a);
  const into = new Uint8Array(64);
  assert.deepEqual([...(consumer.read(a.slot, a.seq, into) ?? [])], Array(16).fill(7));
  const b = producer.publish(16, write(8, 16));
  const c = producer.publish(16, write(9, 16));
  assert.ok(b && c && a.slot !== b.slot && b.slot !== c.slot);
  // 读 c 的时候生产者又发了两张：第一张写进没用过的槽，第二张没有能写的槽(c 占着、b 没读、第一张是最新的)
  const read = mem.read.bind(mem);
  let published: ({ slot: number; seq: number } | null)[] = [];
  mem.read = (offset, target, length) => {
    published = [producer.publish(16, write(1, 16)), producer.publish(16, write(2, 16))];
    read(offset, target, length);
  };
  assert.deepEqual([...(consumer.read(c.slot, c.seq, into) ?? [])], Array(16).fill(9));
  mem.read = read;
  const [d, none] = published;
  assert.ok(d && d.slot !== c.slot && d.slot !== b.slot);
  assert.equal(none, null);
  // c 读完了：写进 c 那一槽；之后 b、d 没读，没有能写的槽
  const e = producer.publish(16, write(3, 16));
  assert.equal(e?.slot, c.slot);
  assert.equal(producer.ready(), false);
  assert.equal(producer.publish(16, write(4, 16)), null);
  // b 读完了，那一槽能再写
  assert.ok(consumer.read(b.slot, b.seq, into));
  assert.equal(producer.ready(), true);
  const f = producer.publish(16, write(5, 16));
  assert.equal(f?.slot, b.slot);
  // 不要的一份(没人等它)也放开那一槽
  assert.equal(producer.ready(), false);
  consumer.skip(d.slot, d.seq);
  assert.equal(producer.ready(), true);
  // 序号对不上(槽已被改写)
  assert.equal(consumer.read(a.slot, a.seq, into), null);
  assert.equal(producer.publish(EYE_SLOT_BYTES + 1, () => undefined), null);
  assert.throws(() => new EyeArea(new BufferMemory(layout(false).size), layout(false)));
});

const FRAME: XrFrame = {
  seq: 42, time: 1234.5, hz: 90, session: 'tracking', headset: 'Index', dashboard: true,
  poses: {
    standing: { head: { valid: true, mat: [1, 0, 0, 0.5, 0, 1, 0, 1.5, 0, 0, 1, -1] }, left: { valid: false, mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }, right: { valid: true, mat: [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0] } },
    anchored: { head: { valid: true, mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }, left: { valid: true, mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }, right: { valid: true, mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] } },
  },
  controllers: { left: { index: 3, model: 'knuckles_left', tip: [1, 0, 0, 0, 0, 1, 0, 0.25, 0, 0, 1, -0.5] }, right: null },
  actions: { '/actions/main/in/Click': { left: { bound: true, down: true, changed: true, x: 0, y: 0, origin: 7 }, right: { bound: false, down: false, changed: false, x: 0.5, y: -0.25, origin: 0 } } },
  layers: { keyboard: { width: 1024, height: 512, span: 0.75, shown: true } },
};

test('快照编码后解码不变', () => {
  assert.deepEqual(decodeFrame(encodeFrame(FRAME)), FRAME);
});

test('事件和结果编码后解码不变', () => {
  const all: XrIncoming[] = [
    { kind: 'connected' }, { kind: 'disconnected' }, { kind: 'universe' }, { kind: 'standingReset' }, { kind: 'roomSetup' }, { kind: 'overflow' },
    { kind: 'hit', request: 3, hit: { u: 0.25, v: 0.5, point: [1, 2, 3] } }, { kind: 'hit', request: 4, hit: null },
    { kind: 'room', request: 5, room: { standing: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 2], bounds: [[[0, 0, 0], [1, 0, 0], [1, 2, 0], [0, 2, 0]]] } },
    { kind: 'room', request: 6, room: null }, { kind: 'commit', request: 7, ok: true },
    { kind: 'eye', request: 8, eye: { eye: 1, box: { left: 1, top: 2, right: 30, bottom: 40 }, width: 2000, height: 2200, slot: 2, slotSeq: 9, frustum: { left: -1, right: 1, top: -1.25, bottom: 1 }, eyeToHead: [1, 0, 0, 0.03125, 0, 1, 0, 0, 0, 0, 1, 0], head: { valid: true, mat: [1, 0, 0, 0, 0, 1, 0, 1.5, 0, 0, 1, 0] } } },
    { kind: 'eye', request: 9, eye: null },
  ];
  for (const e of all) assert.deepEqual(decodeIncoming(encodeIncoming(e)), e);
});

test('期望状态编码后解码不变；不合格的整份拒绝', () => {
  const layers: XrLayer[] = [
    { key: 'keyboard', name: '键盘', source: { panel: 'yanuo.shell-classic' }, place: { space: 'anchored', mat: [1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, -1] }, meters: 0.5, fullWidth: 1024, sort: 0, shown: true, standby: false, everyFrame: true },
    { key: 'dot.left', source: { image: 'pointer' }, place: { device: 'left', mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }, meters: 0.0078125, sort: 10, shown: false, standby: false, everyFrame: false, bounds: [0, 0.5, 0.5, 1] },
    { key: 'page', source: { canvas: 'src/canvas.ts' }, place: null, meters: 1, sort: 0, shown: false, standby: true, everyFrame: false },
  ];
  const sets = [{ name: '/actions/main', block: true }];
  assert.deepEqual(decodeDesired(encodeDesired({ layers, sets })), { layers, sets });
  const bad = (patch: Partial<XrLayer>): Uint8Array => encodeDesired({ layers: [{ ...layers[0] as XrLayer, ...patch }], sets: [] });
  assert.throws(() => decodeDesired(bad({ meters: 0 })), BadMessage);
  assert.throws(() => decodeDesired(bad({ meters: Number.NaN })), BadMessage);
  assert.throws(() => decodeDesired(bad({ key: '' })), BadMessage);
  assert.throws(() => decodeDesired(bad({ place: { space: 'standing', mat: [1, 0, 0, Infinity, 0, 1, 0, 0, 0, 0, 1, 0] } })), BadMessage);
  assert.throws(() => decodeDesired(bad({ bounds: [0, 0, 2, 1] })), BadMessage);
  assert.throws(() => decodeDesired(encodeDesired({ layers: [layers[0] as XrLayer, layers[0] as XrLayer], sets: [] })), BadMessage);
  assert.throws(() => decodeDesired(Uint8Array.of(1, 2, 3)), BadMessage);
});

test('一次性指令编码后解码不变；不合格的拒绝', () => {
  const all: XrCommand[] = [
    { kind: 'image', name: 'ring', width: 2, height: 1, pixels: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) },
    { kind: 'pulse', hand: 'right', action: '/actions/pad/out/Haptic', seconds: 0.0625, strength: 0.5 },
    { kind: 'hit', request: 1, layer: 'keyboard', source: [0, 1, 0], dir: [0, 0, -1], space: 'anchored' },
    { kind: 'bindings', set: '/actions/pad' }, { kind: 'room', request: 2 },
    { kind: 'preview', room: { standing: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], bounds: [[[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]] } },
    { kind: 'commit', request: 3 }, { kind: 'revert' },
    { kind: 'eye', request: 4, eye: 0, box: { left: 10, top: 20, right: 110, bottom: 220 }, space: 'standing' },
  ];
  for (const c of all) assert.deepEqual(decodeCommand(encodeCommand(c)), c);
  assert.throws(() => decodeCommand(encodeCommand({ kind: 'image', name: 'x', width: 2, height: 2, pixels: new Uint8Array(3) })), BadMessage);
  assert.throws(() => decodeCommand(encodeCommand({ kind: 'eye', request: 1, eye: 0, box: { left: 5, top: 0, right: 5, bottom: 9 }, space: 'raw' })), BadMessage);
  assert.equal(decodeCommand(encodeCommand({ kind: 'pulse', hand: 'left', action: 'a', seconds: 99, strength: 3 })).kind, 'pulse');
});

test('生成的 xr-protocol.ts 和 schema 对得上(改了 schema 要跑 scripts/gen-xr-protocol.ts)', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const schema = fs.readFileSync(path.join(root, 'src/shared/xr-protocol.fbs'));
  const generated = fs.readFileSync(path.join(root, 'src/shared/xr-protocol.ts'), 'utf8');
  const hash = crypto.createHash('sha256').update(schema).digest('hex');
  assert.ok(generated.includes(`schema sha256: ${hash}`));
});
