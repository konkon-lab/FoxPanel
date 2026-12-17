import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { LogLevel, XrFrame, XrLayer } from '@konkon-lab/foxpanel-sdk';
import { BufferMemory, EVENTS_BYTES, EyeArea, layout, Ring, Slot, COMMANDS_BYTES, DESIRED_MAX, SNAPSHOT_MAX, heartbeatOf, writeHeader, type Layout } from '../src/shared/xr-channel.ts';
import { decodeCommand, decodeDesired, encodeFrame, encodeIncoming, IMAGES_MAX, type XrCommand, type XrDesired, type XrIncoming } from '../src/shared/xr-codec.ts';
import type { XrRequest, XrToProcess } from '../src/shared/xr-thread.ts';
import { Owned } from '../src/component-host/owned.ts';
import { ASK_MS, BEAT_MS, XrHost, type XrNative, type XrSegment } from '../src/component-host/xr.ts';

// 不碰原生库的段：关掉时记下；broken 为真时读写抛出
class FakeSegment extends BufferMemory implements XrSegment {
  closed = false;
  broken = false;
  close(): void { this.closed = true; }
  override read(offset: number, into: Uint8Array, length: number): void {
    if (this.broken) throw new Error('segment gone');
    super.read(offset, into, length);
  }
}

// 不碰原生库的事件和等待：自动复位；timeout() 让挂着的等待都超时
class FakeNative implements XrNative {
  readonly segments = new Map<bigint, FakeSegment>();
  readonly closed = new Set<bigint>();
  private readonly signaled = new Set<bigint>();
  private waiters: { handles: readonly bigint[]; resolve: (r: number) => void }[] = [];
  private next = 100n;
  eventError = false;              // 为真时 createEvent 抛出
  clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  handle(): bigint {
    return this.next++;
  }

  open(mapping: bigint, size: number): XrSegment {
    const mem = this.segments.get(mapping);
    if (!mem || mem.size !== size) throw new Error(`no segment ${mapping}`);
    return mem;
  }

  createEvent(): bigint {
    if (this.eventError) throw new Error('no event');
    return this.handle();
  }

  setEvent(h: bigint): boolean {
    const i = this.waiters.findIndex(w => w.handles.includes(h));
    const w = this.waiters[i];
    if (w) {
      this.waiters.splice(i, 1);
      w.resolve(w.handles.indexOf(h));
    } else this.signaled.add(h);
    return true;
  }

  closeHandle(h: bigint): boolean {
    this.closed.add(h);
    return true;
  }

  waitAny(handles: readonly bigint[], _ms: number): Promise<number> {
    const i = handles.findIndex(h => this.signaled.has(h));
    const h = handles[i];
    if (h !== undefined) {
      this.signaled.delete(h);
      return Promise.resolve(i);
    }
    return new Promise(resolve => { this.waiters.push({ handles, resolve }); });
  }

  timeout(): void {
    const waiters = this.waiters;
    this.waiters = [];
    this.clock.ms += 1000;
    for (const w of waiters) w.resolve(-1);
  }

  get waiting(): number {
    return this.waiters.length;
  }
}

interface Clock { ms: number }

// 运行时那一侧：建段、写快照和事件、读期望状态和指令
class Side {
  readonly mem: FakeSegment;
  readonly at: Layout;
  readonly mapping: bigint;
  readonly event: bigint;
  private readonly native: FakeNative;
  private readonly snapshot: Slot;
  private readonly desiredSlot: Slot;
  private readonly events: Ring;
  private readonly commandRing: Ring;
  private readonly buf = { bytes: new Uint8Array(16) };

  constructor(native: FakeNative, eyes = false) {
    this.native = native;
    this.at = layout(eyes);
    this.mem = new FakeSegment(this.at.size);
    writeHeader(this.mem, this.at);
    this.mapping = native.handle();
    this.event = native.handle();
    native.segments.set(this.mapping, this.mem);
    this.snapshot = new Slot(this.mem, this.at.snapshot, SNAPSHOT_MAX);
    this.desiredSlot = new Slot(this.mem, this.at.desired, DESIRED_MAX);
    this.events = new Ring(this.mem, this.at.events, EVENTS_BYTES);
    this.commandRing = new Ring(this.mem, this.at.commands, COMMANDS_BYTES);
  }

  link(component: string, lease = 1): Extract<XrToProcess, { t: 'xrLink' }> {
    return { t: 'xrLink', component, lease, mapping: String(this.mapping), event: String(this.event), size: this.at.size, eyes: this.at.eye >= 0 };
  }

  frame(f: XrFrame): void {
    this.snapshot.put(encodeFrame(f));
    this.native.setEvent(this.event);
  }

  send(e: XrIncoming, wake = true): void {
    assert.ok(this.events.push(encodeIncoming(e)));
    if (wake) this.native.setEvent(this.event);
  }

  get desired(): XrDesired | null {
    const got = this.desiredSlot.take(this.buf);
    return got && decodeDesired(got.data);
  }

  commands(): XrCommand[] {
    const out: XrCommand[] = [];
    this.commandRing.drain(this.buf, r => { out.push(decodeCommand(r)); });
    return out;
  }

  get beat(): number {
    return heartbeatOf(this.mem, this.at);
  }

  // 在事件队列读指针处放一条长度不合理的记录
  breakEvents(): void {
    const tail = this.mem.u32(this.at.events + 64);
    this.mem.setU32(this.at.events + 128 + (tail % EVENTS_BYTES), 0xfffffff0);
    this.mem.setU32(this.at.events, (tail + 8) >>> 0);
    this.native.setEvent(this.event);
  }
}

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

interface Timer { ms: number; fn: () => void; cancelled: boolean }

const WALL = 1_700_000_000_000;   // 假的墙上时间在时钟 0 时的值(毫秒)

function setup(load?: () => Promise<XrNative>): {
  host: XrHost; native: FakeNative; posts: XrRequest[]; logs: { id: string; text: string; level: LogLevel }[]; clock: Clock; beats: (() => void)[]; owner: Owned;
  timers: Timer[]; fire(ms: number): void;
} {
  const clock: Clock = { ms: 0 };
  const native = new FakeNative(clock);
  const posts: XrRequest[] = [];
  const logs: { id: string; text: string; level: LogLevel }[] = [];
  const beats: (() => void)[] = [];
  const timers: Timer[] = [];
  // 执行没取消的、时长为 ms 的计时
  const fire = (ms: number): void => {
    for (const t of timers.splice(0)) if (!t.cancelled && t.ms === ms) t.fn();
  };
  const host = new XrHost({
    native: load ?? (() => Promise.resolve(native)),
    post: m => { posts.push(m); },
    log: (id, text, level) => { logs.push({ id, text, level }); },
    guard: (_id, _what, fn) => { fn(); },
    now: () => clock.ms,
    wall: () => WALL + clock.ms,
    every: (ms, fn) => {
      assert.equal(ms, BEAT_MS);
      beats.push(fn);
      return () => { beats.splice(beats.indexOf(fn), 1); };
    },
    after: (ms, fn) => {
      const t: Timer = { ms, fn, cancelled: false };
      timers.push(t);
      return () => { t.cancelled = true; };
    },
    delay: () => Promise.resolve(),
  });
  return { host, native, posts, logs, clock, beats, owner: new Owned(), timers, fire };
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const frameOf = (seq: number): XrFrame => ({
  seq, time: seq * 10, hz: 90, session: 'tracking', headset: 'X', dashboard: false,
  poses: { standing: { head: { valid: true, mat: IDENTITY }, left: { valid: false, mat: IDENTITY }, right: { valid: false, mat: IDENTITY } } },
  controllers: { left: null, right: null }, actions: {}, layers: {},
});
const layer = (key: string): XrLayer => ({ key, source: { panel: 'p' }, place: null, meters: 1, shown: true });

test('取用：选项补全后发给宿主；空间不认识时抛出；再取用时先放掉原来的', () => {
  const { host, posts, owner } = setup();
  const xr = host.serviceFor('a', owner);
  assert.throws(() => xr.acquire({ spaces: ['nowhere' as 'raw'] }), /spaces/);
  const first = xr.acquire({ spaces: ['raw', 'standing', 'raw'] });
  assert.deepEqual(posts, [{ t: 'xrAcquire', component: 'a', lease: 1, options: { spaces: ['standing', 'raw'], frames: true, eyes: false } }]);
  assert.equal(first.session, 'off');
  assert.equal(first.frame, null);
  xr.acquire({ frames: false });
  assert.deepEqual(posts.slice(1), [
    { t: 'xrRelease', component: 'a', lease: 1 },
    { t: 'xrAcquire', component: 'a', lease: 2, options: { spaces: ['standing'], frames: false, eyes: false } },
  ]);
  assert.equal(owner.size, 1);
});

test('交来段：核对段头，写取用前定的期望状态和心跳，快照和事件交给回调', async () => {
  const { host, native, beats, clock, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  handle.setLayers([layer('one')]);
  handle.setActionSets([{ name: '/actions/a', block: false }]);
  const side = new Side(native);
  clock.ms = 1234;
  host.receive(side.link('a'));
  await settle();
  assert.deepEqual(side.desired?.layers.map(l => l.key), ['one']);
  assert.deepEqual(side.desired?.sets, [{ name: '/actions/a', block: false }]);
  assert.equal(side.beat, 1234);
  clock.ms = 1734;
  assert.equal(beats.length, 1);
  beats[0]?.();
  assert.equal(side.beat, 1734);

  const frames: number[] = [];
  const events: string[] = [];
  handle.onFrame(f => frames.push(f.seq));
  const off = handle.onEvent(e => events.push(e.kind));
  side.frame(frameOf(1));
  await settle();
  assert.deepEqual(frames, [1]);
  assert.equal(handle.frame?.seq, 1);
  assert.equal(handle.session, 'tracking');
  native.setEvent(side.event);   // 序号没变：不再回调
  await settle();
  assert.deepEqual(frames, [1]);
  side.send({ kind: 'universe' });
  side.frame(frameOf(2));
  await settle();
  assert.deepEqual(frames, [1, 2]);
  assert.deepEqual(events, ['universe']);
  off();
  side.send({ kind: 'roomSetup' });
  await settle();
  assert.deepEqual(events, ['universe']);

  handle.setLayers([layer('two'), layer('three')]);
  assert.deepEqual(side.desired?.layers.map(l => l.key), ['two', 'three']);
  assert.deepEqual(side.desired?.sets, [{ name: '/actions/a', block: false }]);
});

test('超时醒来：只读事件，不交快照', async () => {
  const { host, native, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const frames: number[] = [];
  const events: string[] = [];
  handle.onFrame(f => frames.push(f.seq));
  handle.onEvent(e => events.push(e.kind));
  side.send({ kind: 'standingReset' }, false);
  new Slot(side.mem, side.at.snapshot, SNAPSHOT_MAX).put(encodeFrame(frameOf(5)));
  native.timeout();
  await settle();
  assert.deepEqual(events, ['standingReset']);
  assert.deepEqual(frames, []);
  assert.equal(native.waiting, 1);
});

test('期望状态和指令：本地按运行时的规则先读一遍，不合格的抛出或拒绝', async () => {
  const { host, native, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  handle.setLayers([layer('one')]);
  assert.throws(() => handle.setLayers([layer('dup'), layer('dup')]), /重复/);
  assert.throws(() => handle.setLayers([{ ...layer('w'), meters: 0 }]), /宽度/);
  assert.deepEqual(side.desired?.layers.map(l => l.key), ['one']);
  assert.throws(() => handle.image('dot', 2, 2, new Uint8Array(3)), /图像/);
  await assert.rejects(handle.hit('one', [0, 0, 0], [0, 0, Number.NaN], 'standing'), /射线方向/);
  handle.pulse('left', '/actions/a/out/haptic', 0.1, 0.5);
  handle.bindings('/actions/a');
  handle.preview({ standing: IDENTITY, bounds: [] });
  handle.revert();
  handle.image('dot', 1, 1, Uint8Array.of(1, 2, 3, 4));
  assert.deepEqual(side.commands().map(c => c.kind), ['pulse', 'bindings', 'preview', 'revert', 'image']);
});

test('等结果的指令：按请求号交回结果，种类对不上的不用；没有段时直接回空', async () => {
  const { host, native, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  assert.equal(await handle.room(), null);
  assert.equal(await handle.commit(), false);
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const hit = handle.hit('one', [0, 0, 0], [0, 0, -1], 'standing');
  const room = handle.room();
  const commit = handle.commit();
  const sent = side.commands();
  assert.deepEqual(sent.map(c => c.kind), ['hit', 'room', 'commit']);
  const req = sent.map(c => ('request' in c ? c.request : -1));
  assert.equal(new Set(req).size, 3);
  side.send({ kind: 'room', request: req[0] ?? 0, room: null });   // 种类对不上：不用
  side.send({ kind: 'commit', request: req[2] ?? 0, ok: true });
  side.send({ kind: 'room', request: req[1] ?? 0, room: { standing: IDENTITY, bounds: [[[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]] } });
  side.send({ kind: 'hit', request: req[0] ?? 0, hit: { u: 0.25, v: 0.5, point: [1, 2, 3] } });
  await settle();
  assert.deepEqual(await hit, { u: 0.25, v: 0.5, point: [1, 2, 3] });
  assert.equal((await room)?.bounds.length, 1);
  assert.equal(await commit, true);
});

test('指令队列满了：丢掉这一条，等结果的回空；满着的这一段只记一行 warn', async () => {
  const { host, native, logs, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const full = (): number => logs.filter(l => l.level === 'warn' && l.id === 'a' && /queue full/.test(l.text)).length;
  for (let i = 0; i < 40_000; i++) handle.pulse('left', '/actions/a/out/haptic', 0.1, 1);
  assert.equal(await handle.commit(), false);
  assert.equal(full(), 1);
  side.commands();
  assert.equal(await Promise.race([handle.commit(), settle().then(() => 'pending')]), 'pending');
  for (let i = 0; i < 40_000; i++) handle.pulse('left', '/actions/a/out/haptic', 0.1, 1);
  assert.equal(full(), 2);
});

test('运行时重起再交来段：等着的回空，换用新段，重写期望状态、重新上传图像，旧段收尾', async () => {
  const { host, native, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const old = new Side(native);
  host.receive(old.link('a'));
  await settle();
  handle.setLayers([layer('one')]);
  handle.image('dot', 1, 1, Uint8Array.of(1, 2, 3, 4));
  old.commands();
  const waiting = handle.commit();
  const next = new Side(native);
  host.receive(next.link('a'));
  await settle();
  assert.equal(await waiting, false);
  assert.ok(old.mem.closed);
  assert.ok(native.closed.has(old.event));
  assert.deepEqual(next.desired?.layers.map(l => l.key), ['one']);
  assert.deepEqual(next.commands().map(c => (c.kind === 'image' ? c.name : c.kind)), ['dot']);
  next.frame(frameOf(1));
  await settle();
  assert.equal(handle.frame?.seq, 1);
  assert.equal(native.waiting, 1);
});

test('放掉：发给宿主、叫醒等待后关掉段和句柄，之后的调用不做什么；组件卸载时自动放掉', async () => {
  const { host, native, posts, owner } = setup();
  const xr = host.serviceFor('a', owner);
  const handle = xr.acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const waiting = handle.room();
  handle.release();
  assert.equal(await waiting, null);
  await settle();
  assert.deepEqual(posts.at(-1), { t: 'xrRelease', component: 'a', lease: 1 });
  assert.ok(side.mem.closed);
  assert.ok(native.closed.has(side.event));
  assert.equal(native.waiting, 0);
  assert.equal(owner.size, 0);
  handle.setLayers([layer('late')]);
  handle.release();
  assert.equal(posts.filter(p => p.t === 'xrRelease').length, 1);

  const again = xr.acquire();
  const side2 = new Side(native);
  host.receive(side2.link('a', 2));
  await settle();
  assert.equal(owner.size, 1);
  owner.release(fn => { fn(); });
  await settle();
  assert.deepEqual(posts.at(-1), { t: 'xrRelease', component: 'a', lease: 2 });
  assert.ok(side2.mem.closed);
  assert.equal(await again.commit(), false);
});

test('眼睛图像：从大图区拷出这一块；没要 eyes 时回空', async () => {
  const plain = setup();
  assert.equal(await plain.host.serviceFor('a', plain.owner).acquire().eye(0, { left: 0, top: 0, right: 1, bottom: 1 }, 'standing'), null);

  const { host, native, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire({ eyes: true });
  const side = new Side(native, true);
  host.receive(side.link('a'));
  await settle();
  const box = { left: 10, top: 20, right: 12, bottom: 21 };
  const pending = handle.eye(1, box, 'raw');
  const [cmd] = side.commands();
  assert.equal(cmd?.kind, 'eye');
  const pixels = Uint8Array.from({ length: 8 }, (_, i) => i + 1);
  const published = new EyeArea(side.mem, side.at).publish(pixels.length, offset => side.mem.write(offset, pixels));
  assert.ok(published && cmd?.kind === 'eye');
  side.send({
    kind: 'eye', request: cmd.request, eye: {
      eye: 1, box, width: 100, height: 80, slot: published.slot, slotSeq: published.seq,
      frustum: { left: -1, right: 1, top: 1, bottom: -1 }, eyeToHead: IDENTITY, head: { valid: true, mat: IDENTITY },
    },
  });
  await settle();
  const image = await pending;
  assert.deepEqual(image?.rgba, pixels);
  assert.equal(image?.width, 100);
  assert.deepEqual(image?.box, box);

  // 没人等的(请求号不认识)也记下读完，运行时能再写那些槽
  const area = new EyeArea(side.mem, side.at);
  const held: { slot: number; seq: number }[] = [];
  for (let got = area.publish(1, () => undefined); got; got = area.publish(1, () => undefined)) held.push(got);
  assert.equal(area.ready(), false);
  for (const { slot, seq } of held) {
    side.send({
      kind: 'eye', request: 999, eye: {
        eye: 1, box, width: 100, height: 80, slot, slotSeq: seq, frustum: { left: -1, right: 1, top: 1, bottom: -1 }, eyeToHead: IDENTITY, head: { valid: true, mat: IDENTITY },
      },
    });
  }
  await settle();
  assert.equal(area.ready(), true);
  assert.ok(area.publish(1, () => undefined));
});

test('事件队列坏了：记一行，补一条 overflow；段头不对、没有把手时关掉交来的句柄；xrFailed 记 warn', async () => {
  const { host, native, logs, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const events: string[] = [];
  handle.onEvent(e => events.push(e.kind));
  side.breakEvents();
  await settle();
  assert.deepEqual(events, ['overflow']);
  assert.ok(logs.some(l => /event queue broken/.test(l.text)));

  const eyes = new Side(native, true);   // 取用时没要 eyes：段头对不上
  host.receive(eyes.link('a'));
  await settle();
  assert.ok(eyes.mem.closed);
  assert.ok(native.closed.has(eyes.event));
  assert.ok(logs.some(l => l.level === 'warn' && /段不对/.test(l.text)));

  const stray = new Side(native);
  host.receive(stray.link('nobody'));
  await settle();
  assert.ok(native.closed.has(stray.mapping) && native.closed.has(stray.event));

  host.receive({ t: 'xrFailed', component: 'a', lease: 1, reason: 'no SteamVR' });
  assert.deepEqual(logs.at(-1), { id: 'a', text: 'vr: no SteamVR', level: 'warn' });
});

test('取用编号：不是当前取用的 xrLink 关掉句柄、xrFailed 不理；当前取用的 xrFailed 结束这次取用', async () => {
  const { host, native, logs, owner } = setup();
  const xr = host.serviceFor('a', owner);
  xr.acquire();
  const handle = xr.acquire();
  const stale = new Side(native);
  host.receive(stale.link('a', 1));
  host.receive({ t: 'xrFailed', component: 'a', lease: 1, reason: 'old' });
  await settle();
  assert.ok(native.closed.has(stale.mapping) && native.closed.has(stale.event));
  assert.ok(!logs.some(l => l.text === 'vr: old'));
  const side = new Side(native);
  host.receive(side.link('a', 2));
  await settle();
  side.frame(frameOf(1));
  await settle();
  assert.equal(handle.session, 'tracking');
  const waiting = handle.room();
  host.receive({ t: 'xrFailed', component: 'a', lease: 2, reason: 'runtime stopped' });
  assert.equal(await waiting, null);
  assert.equal(handle.session, 'off');
  await settle();
  assert.ok(side.mem.closed);
  // 结束后交来的段不用
  const late = new Side(native);
  host.receive(late.link('a', 2));
  await settle();
  assert.ok(native.closed.has(late.mapping) && native.closed.has(late.event));
  assert.equal(handle.session, 'off');
  assert.equal(await handle.room(), null);
});

test('图像：宽高超过 256、名字超过 64 个时抛出，同名的覆盖；写不下的留到下一次醒来再写，换段时逐张重写', async () => {
  const { host, native, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const big = (side: number): Uint8Array => new Uint8Array(side * side * 4);
  assert.throws(() => handle.image('huge', 257, 1, big(257).subarray(0, 257 * 4)), TypeError);
  for (let i = 0; i < IMAGES_MAX; i++) handle.image(`n${i}`, 1, 1, Uint8Array.of(1, 2, 3, 4));
  assert.throws(() => handle.image('one more', 1, 1, Uint8Array.of(1, 2, 3, 4)), /64/);
  handle.image('n0', 1, 1, Uint8Array.of(5, 6, 7, 8));
  for (let i = 1; i < IMAGES_MAX; i++) handle.image(`n${i}`, 256, 256, big(256));
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const names = (): string[] => side.commands().flatMap(c => (c.kind === 'image' ? [c.name] : []));
  const first = names();
  assert.ok(first.length > 0 && first.length < IMAGES_MAX, '一次写不下全部');
  assert.equal(first[0], 'n0');
  const sent = [...first];
  for (let i = 0; i < 40 && sent.length < IMAGES_MAX; i++) {
    native.timeout();
    await settle();
    sent.push(...names());
  }
  assert.deepEqual(sent, Array.from({ length: IMAGES_MAX }, (_, i) => `n${i}`));
});

test('等结果的指令：5 秒内没有结果时回空，之后到的结果不用；按时到的结果撤掉计时', async () => {
  const { host, native, owner, fire } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const late = handle.room();
  const [cmd] = side.commands();
  assert.ok(cmd?.kind === 'room');
  fire(ASK_MS);
  assert.equal(await late, null);
  side.send({ kind: 'room', request: cmd.request, room: { standing: IDENTITY, bounds: [] } });
  await settle();
  const quick = handle.commit();
  const [next] = side.commands();
  assert.ok(next?.kind === 'commit');
  side.send({ kind: 'commit', request: next.request, ok: true });
  await settle();
  assert.equal(await quick, true);
});

test('事件溢出：等着的结果都回空，overflow 照常交给组件', async () => {
  const { host, native, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const events: string[] = [];
  handle.onEvent(e => events.push(e.kind));
  const hit = handle.hit('one', [0, 0, 0], [0, 0, -1], 'standing');
  const room = handle.room();
  side.send({ kind: 'overflow' });
  await settle();
  assert.deepEqual([await hit, await room], [null, null]);
  assert.deepEqual(events, ['overflow']);
});

test('读段时出错：记一行 warn，停心跳，等着的回空，把手停用这一段', async () => {
  const { host, native, logs, beats, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  side.frame(frameOf(1));
  await settle();
  const waiting = handle.room();
  side.commands();
  side.mem.broken = true;
  side.frame(frameOf(2));
  await settle();
  assert.equal(await waiting, null);
  assert.ok(logs.some(l => l.level === 'warn' && l.text === 'vr: channel failed: segment gone'));
  assert.equal(beats.length, 0);
  assert.equal(handle.session, 'off');
  assert.ok(side.mem.closed);
  assert.ok(native.closed.has(side.event));
  side.mem.broken = false;
  handle.setLayers([layer('late')]);
  assert.deepEqual(side.desired?.layers, [], '停用的段不写');
  assert.equal(await handle.room(), null);
});

test('建退出事件失败：关掉段和快照事件，记一行 warn', async () => {
  const { host, native, logs, owner } = setup();
  host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  native.eventError = true;
  host.receive(side.link('a'));
  await settle();
  assert.ok(side.mem.closed);
  assert.ok(native.closed.has(side.event));
  assert.ok(logs.some(l => l.level === 'warn' && l.text === 'vr: no event'));
});

test('加载原生部分期间：把手放掉了，或又交来新的段，先交来的这一份关掉句柄', async () => {
  const opens: (() => void)[] = [];
  const gate = setup(() => new Promise(resolve => opens.push(() => resolve(gate.native))));
  const xr = gate.host.serviceFor('a', gate.owner);
  // 又交来新的段：旧的关掉，用新的
  const handle = xr.acquire();
  const first = new Side(gate.native);
  const second = new Side(gate.native);
  gate.host.receive(first.link('a'));
  gate.host.receive(second.link('a'));
  for (const open of opens.splice(0)) open();
  await settle();
  assert.ok(gate.native.closed.has(first.mapping) && gate.native.closed.has(first.event));
  assert.ok(!second.mem.closed);
  second.frame(frameOf(1));
  await settle();
  assert.equal(handle.frame?.seq, 1);
  // 放掉了：交来的关掉
  const again = xr.acquire();
  const third = new Side(gate.native);
  gate.host.receive(third.link('a', 2));
  again.release();
  for (const open of opens.splice(0)) open();
  await settle();
  assert.ok(gate.native.closed.has(third.mapping) && gate.native.closed.has(third.event));
  assert.ok(!third.mem.closed, '没映射过');
});

test('原生部分的模块被导入时不加载 koffi', async () => {
  await import('../src/shared/xr-memory.ts');
  const cache = createRequire(import.meta.url).cache;
  assert.ok(!Object.keys(cache).some(k => /[\\/]koffi[\\/]/.test(k)));
});

test('断开事件：session 变成 off，直到下一份快照', async () => {
  const { host, native, owner } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  side.frame(frameOf(1));
  await settle();
  assert.equal(handle.session, 'tracking');
  side.send({ kind: 'disconnected' });
  await settle();
  assert.equal(handle.session, 'off');
  side.frame(frameOf(2));
  await settle();
  assert.equal(handle.session, 'tracking');
});

test('运行时停了(xrDown)：把手照旧有效，交一份没连着的快照和断开事件、等着的回空；运行时起来后交来新的段，期望状态和图像重写', async () => {
  const { host, native, owner, posts } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const frames: XrFrame[] = [];
  const events: string[] = [];
  handle.onFrame(f => { frames.push(f); });
  handle.onEvent(e => { events.push(e.kind); });
  // 还没有帧时停了：不交什么
  host.receive({ t: 'xrDown', component: 'a', lease: 1 });
  assert.deepEqual([frames.length, events.length, handle.session], [0, 0, 'off']);
  const old = new Side(native);
  host.receive(old.link('a'));
  await settle();
  handle.setLayers([layer('one')]);
  handle.image('dot', 1, 1, Uint8Array.of(1, 2, 3, 4));
  old.frame(frameOf(1));
  await settle();
  assert.equal(handle.session, 'tracking');
  const waiting = handle.room();
  // 不是当前取用的不理
  host.receive({ t: 'xrDown', component: 'a', lease: 9 });
  assert.equal(handle.session, 'tracking');
  host.receive({ t: 'xrDown', component: 'a', lease: 1 });
  assert.equal(await waiting, null);
  assert.equal(handle.session, 'off');
  assert.deepEqual(handle.frame && { seq: handle.frame.seq, session: handle.frame.session, time: handle.frame.time }, { seq: 0, session: 'off', time: WALL });
  assert.deepEqual(events, ['disconnected']);
  assert.equal(frames.length, 2);
  await settle();
  assert.ok(old.mem.closed);
  // 再来一次不重复交
  host.receive({ t: 'xrDown', component: 'a', lease: 1 });
  assert.deepEqual([frames.length, events.length], [2, 1]);
  // 停着时的调用：不等结果的丢掉，等结果的回空，期望状态照常收下
  handle.setLayers([layer('two')]);
  assert.equal(await handle.commit(), false);
  // 运行时起来：同一次取用交来新的段，不另发取用
  const next = new Side(native);
  host.receive(next.link('a'));
  await settle();
  assert.deepEqual(posts.map(p => p.t), ['xrAcquire']);
  assert.deepEqual(next.desired?.layers.map(l => l.key), ['two']);
  assert.deepEqual(next.commands().map(c => (c.kind === 'image' ? c.name : c.kind)), ['dot']);
  next.send({ kind: 'connected' }, false);
  next.frame(frameOf(5));
  await settle();
  assert.equal(handle.session, 'tracking');
  assert.deepEqual(events, ['disconnected', 'connected']);
});

test('运行时停了时交来的段还在加载原生部分：先交来的这一份关掉句柄', async () => {
  let resolve: (n: XrNative) => void = () => undefined;
  const loading = new Promise<XrNative>(r => { resolve = r; });
  const { host, native, owner } = setup(() => loading);
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  host.receive({ t: 'xrDown', component: 'a', lease: 1 });
  resolve(native);
  await settle();
  assert.ok(native.closed.has(side.mapping) && native.closed.has(side.event));
  assert.equal(handle.session, 'off');
});

