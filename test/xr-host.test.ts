import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { LogLevel, XrEyeImage, XrFrame, XrHandle, XrLayer } from '@konkon-lab/foxpanel-sdk';
import { BufferMemory, EVENTS_BYTES, layout, Ring, Slot, COMMANDS_BYTES, DESIRED_MAX, SNAPSHOT_MAX, heartbeatOf, writeHeader, type Layout } from '../src/shared/xr-channel.ts';
import { decodeCommand, decodeDesired, encodeFrame, encodeIncoming, EYE_BYTES_MAX, IMAGES_MAX, type EyeSection, type XrCommand, type XrDesired, type XrIncoming } from '../src/shared/xr-codec.ts';
import type { Rows } from '../src/shared/xr-memory.ts';
import type { XrRequest, XrToProcess } from '../src/shared/xr-thread.ts';
import { Owned } from '../src/component-host/owned.ts';
import { ASK_MS, BEAT_MS, BREAK_MAX, BREAK_WINDOW_MS, REACQUIRE_MS, RETIRE_MS, XrHost, type XrNative, type XrSegment } from '../src/component-host/xr.ts';
import { EYE_COPY_MS, EYE_WAIT_MS } from '../src/xr/eyes.ts';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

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

// 不碰原生库的事件和等待：自动复位；timeout() 让挂着的等待都超时，failWait() 让它们都出错。
// 交来的图像段记在 images 里，读出或关掉时拿走；已经拿走的再关、再读记进 misused
class FakeNative implements XrNative {
  readonly segments = new Map<bigint, FakeSegment>();
  readonly closed = new Set<bigint>();
  readonly images = new Map<bigint, Uint8Array>();
  readonly misused: bigint[] = [];
  readError: string | null = null;   // 不为 null 时 readRows 关掉句柄后抛出它
  private readonly signaled = new Set<bigint>();
  private waiters: { handles: readonly bigint[]; resolve: (r: number | null) => void; reject: (e: Error) => void }[] = [];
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
    this.take(h);
    return true;
  }

  // 交来一段图像(运行时交进本进程的)，返回它的句柄
  image(data: Uint8Array): bigint {
    const h = this.handle();
    this.images.set(h, data);
    return h;
  }

  // 关掉句柄；是图像段时返回它的内容
  private take(h: bigint): Uint8Array | undefined {
    const data = this.images.get(h);
    if (this.closed.has(h)) this.misused.push(h);
    this.images.delete(h);
    this.closed.add(h);
    return data;
  }

  readRows(handle: bigint, shape: Rows, into: Uint8Array): void {
    const data = this.take(handle);
    if (this.readError !== null) throw new Error(this.readError);
    if (!data) throw new Error(`no image ${handle}`);
    for (let y = 0; y < shape.rows; y++) into.set(data.subarray(y * shape.pitch, y * shape.pitch + shape.row), y * shape.row);
  }

  waitAny(handles: readonly bigint[], _ms: number): Promise<number | null> {
    const i = handles.findIndex(h => this.signaled.has(h));
    const h = handles[i];
    if (h !== undefined) {
      this.signaled.delete(h);
      return Promise.resolve(i);
    }
    return new Promise((resolve, reject) => { this.waiters.push({ handles, resolve, reject }); });
  }

  timeout(): void {
    this.clock.ms += 1000;
    for (const w of this.waiters.splice(0)) w.resolve(null);
  }

  failWait(reason: string): void {
    for (const w of this.waiters.splice(0)) w.reject(new Error(reason));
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

  constructor(native: FakeNative) {
    this.native = native;
    this.at = layout();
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
    return { t: 'xrLink', component, lease, mapping: String(this.mapping), event: String(this.event), size: this.at.size };
  }

  // 交一段图像给组件的进程并把结果写进事件队列；fields 改结果里的几项
  sendEye(request: number, box: EyeSection['box'], data: Uint8Array, fields: Partial<EyeSection> = {}, wake = true): bigint {
    const handle = this.native.image(data);
    const rows = box.bottom - box.top;
    this.send({
      kind: 'eye', request, eye: {
        eye: 1, box, width: 100, height: 80, handle, bytes: data.length, pitch: data.length / rows, order: 'rgba',
        frustum: { left: -1, right: 1, top: 1, bottom: -1 }, eyeToHead: IDENTITY, head: { valid: true, mat: IDENTITY }, ...fields,
      },
    }, wake);
    return handle;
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
  delays: { ms: number; end: () => void }[];   // 进行中的 delay，调 end 到时
} {
  const clock: Clock = { ms: 0 };
  const native = new FakeNative(clock);
  const posts: XrRequest[] = [];
  const logs: { id: string; text: string; level: LogLevel }[] = [];
  const beats: (() => void)[] = [];
  const timers: Timer[] = [];
  const delays: { ms: number; end: () => void }[] = [];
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
    delay: ms => new Promise(end => { delays.push({ ms, end }); }),
  });
  return { host, native, posts, logs, clock, beats, owner: new Owned(), timers, fire, delays };
}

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

test('组件卸载后的取用：不发消息，不放掉重新加载的组件的把手，给出的把手不起作用', async () => {
  const { host, posts, owner } = setup();
  const old = new Owned();
  const stale = host.serviceFor('a', old);
  old.release(fn => fn());
  const live = host.serviceFor('a', owner).acquire();
  const sent = posts.length;
  const late = stale.acquire();
  late.setLayers([layer('one')]);
  late.onFrame(() => assert.fail('不应收到快照'));
  assert.deepEqual([late.session, late.frame, await late.commit()], ['off', null, false]);
  late.release();
  assert.equal(posts.length, sent);
  live.release();
  assert.deepEqual(posts.slice(sent), [{ t: 'xrRelease', component: 'a', lease: 1 }]);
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

test('等待出错：不论已等了多久，记一行 warn 带原因，隔 1 秒读事件再等；接连出错只记一行；间隔中停下时收尾', async () => {
  const { host, native, owner, logs, delays, clock } = setup();
  const handle = host.serviceFor('a', owner).acquire();
  const side = new Side(native);
  host.receive(side.link('a'));
  await settle();
  const events: string[] = [];
  handle.onEvent(e => events.push(e.kind));
  side.send({ kind: 'standingReset' }, false);
  clock.ms += 900;
  native.failWait('WaitForMultipleObjects 失败');
  await settle();
  assert.deepEqual(logs, [{ id: 'a', text: 'vr: WaitForMultipleObjects 失败', level: 'warn' }]);
  assert.deepEqual(delays.map(d => d.ms), [1000]);
  assert.deepEqual([events, native.waiting], [[], 0]);
  delays.pop()?.end();
  await settle();
  assert.deepEqual([events, native.waiting], [['standingReset'], 1]);

  native.failWait('又一次');
  await settle();
  assert.equal(logs.length, 1);
  handle.release();
  host.receive({ t: 'xrReleased', component: 'a', lease: 1 });
  delays.pop()?.end();
  await settle();
  assert.ok(side.mem.closed);
  assert.equal(native.waiting, 0);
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

test('放掉：发给宿主、等着的回空，运行时回话后关掉段和句柄，之后的调用不做什么；组件卸载时自动放掉', async () => {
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
  host.receive({ t: 'xrReleased', component: 'a', lease: 1 });
  await settle();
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
  host.receive({ t: 'xrReleased', component: 'a', lease: 2 });
  await settle();
  assert.ok(side2.mem.closed);
  assert.equal(await again.commit(), false);
});

// 取用了眼睛图像、交来了段的把手
async function eyeRig(): Promise<ReturnType<typeof setup> & { handle: XrHandle; side: Side }> {
  const s = setup();
  const handle = s.host.serviceFor('a', s.owner).acquire({ eyes: true });
  const side = new Side(s.native);
  s.host.receive(side.link('a'));
  await settle();
  return { ...s, handle, side };
}

// 发一条读眼睛图像的指令，返回等着的结果和运行时收到的请求号
function askEye(handle: XrHandle, side: Side, box: EyeSection['box']): { pending: Promise<XrEyeImage | null>; request: number } {
  const pending = handle.eye(1, box, 'raw');
  const cmd = side.commands().at(-1);
  assert.ok(cmd?.kind === 'eye');
  return { pending, request: cmd.request };
}

const BOX = { left: 10, top: 20, right: 12, bottom: 22 };   // 2 × 2 像素

test('眼睛图像：只读地读出段里各行的像素(去掉每行多出的字节)，读完句柄已关；BGRA 的换成 RGBA；没要 eyes 时回空', async () => {
  const plain = setup();
  assert.equal(await plain.host.serviceFor('a', plain.owner).acquire().eye(0, { left: 0, top: 0, right: 1, bottom: 1 }, 'standing'), null);

  const { native, handle, side, logs } = await eyeRig();
  const padded = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 99, 99, 99, 99, 11, 12, 13, 14, 15, 16, 17, 18, 99, 99, 99, 99]);
  const first = askEye(handle, side, BOX);
  const section = side.sendEye(first.request, BOX, padded);
  await settle();
  const image = await first.pending;
  assert.deepEqual([...(image?.rgba ?? [])], [1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.deepEqual([image?.width, image?.height, image?.box], [100, 80, BOX]);
  assert.ok(native.closed.has(section) && native.images.size === 0);

  const second = askEye(handle, side, BOX);
  side.sendEye(second.request, BOX, Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18]), { order: 'bgra' });
  await settle();
  assert.deepEqual([...((await second.pending)?.rgba ?? [])], [3, 2, 1, 4, 7, 6, 5, 8, 13, 12, 11, 14, 17, 16, 15, 18]);
  assert.deepEqual([native.images.size, native.misused, logs], [0, [], []]);
});

test('眼睛图像：结果不合格(字节数和行距对不上、行距放不下一行、次序不认识、像素超过上限、没有句柄)时关掉句柄、回空、记一行', async () => {
  const { native, handle, side, logs } = await eyeRig();
  const data = new Uint8Array(16);
  // 上限量的是像素的字节数：8192 × 4097 × 4 刚超过，每行多出的字节不计
  const huge = { left: 0, top: 0, right: 8192, bottom: EYE_BYTES_MAX / (8192 * 4) + 1 };
  const cases: [Partial<EyeSection>, RegExp][] = [
    [{ bytes: 20 }, /20 bytes are not 2 rows of 8/],
    [{ pitch: 4, bytes: 8 }, /row pitch 4 does not hold 2 pixels/],
    [{ order: null }, /unknown pixel order/],
    [{ box: huge, pitch: 8192 * 4, bytes: 8192 * 4 * huge.bottom }, /8192x4097 pixels are over the limit/],
  ];
  for (const [fields, why] of cases) {
    const { pending, request } = askEye(handle, side, BOX);
    const section = side.sendEye(request, BOX, data, fields);
    await settle();
    assert.equal(await pending, null);
    assert.ok(native.closed.has(section), String(why));
    assert.match(logs.at(-1)?.text ?? '', why);
  }
  const none = askEye(handle, side, BOX);
  side.sendEye(none.request, BOX, data, { handle: 0n });
  await settle();
  assert.equal(await none.pending, null);
  assert.match(logs.at(-1)?.text ?? '', /no handle/);
  assert.equal(logs.length, cases.length + 1);
  assert.ok(logs.every(l => l.level === 'warn'));
  assert.deepEqual(native.misused, []);
});

test('眼睛图像：段读不出时回空、记一行；没人等的结果(请求号不认识、超时之后才到)只关掉句柄', async () => {
  const { native, handle, side, logs, fire } = await eyeRig();
  native.readError = 'MapViewOfFile 失败 5';
  const broken = askEye(handle, side, BOX);
  const section = side.sendEye(broken.request, BOX, new Uint8Array(16));
  await settle();
  assert.equal(await broken.pending, null);
  assert.ok(native.closed.has(section));
  assert.match(logs.at(-1)?.text ?? '', /eye image dropped: MapViewOfFile 失败 5/);
  native.readError = null;

  const stray = side.sendEye(999, BOX, new Uint8Array(16));
  await settle();
  assert.ok(native.closed.has(stray));

  const late = askEye(handle, side, BOX);
  fire(ASK_MS);
  assert.equal(await late.pending, null);
  const after = side.sendEye(late.request, BOX, new Uint8Array(16));
  await settle();
  assert.ok(native.closed.has(after));
  assert.deepEqual([native.images.size, native.misused, logs.length], [0, [], 1]);
});

test('放掉之后：段留着接着读事件队列、关掉迟到的图像段，等着的回空；运行时回话后读完剩下的再关掉段', async () => {
  const { host, native, handle, side, beats } = await eyeRig();
  const waiting = askEye(handle, side, BOX);
  const frames: number[] = [];
  handle.onFrame(f => frames.push(f.seq));
  handle.release();
  assert.equal(await waiting.pending, null);
  assert.equal(beats.length, 0, '心跳停了');
  await settle();
  assert.ok(!side.mem.closed, '段还留着');
  // 运行时处理放掉之前写进来的结果和快照
  const first = side.sendEye(waiting.request, BOX, new Uint8Array(16));
  side.frame(frameOf(7));
  await settle();
  assert.ok(native.closed.has(first));
  assert.deepEqual(frames, [], '放掉后不再交给组件');
  // 写进来了但没叫醒的：回话到了时读完再关
  const last = side.sendEye(waiting.request, BOX, new Uint8Array(16), {}, false);
  host.receive({ t: 'xrReleased', component: 'a', lease: 1 });
  await settle();
  assert.ok(native.closed.has(last));
  assert.ok(side.mem.closed && native.closed.has(side.event));
  assert.deepEqual([native.images.size, native.misused], [0, []]);
});

test('放掉之后：运行时回话得晚(超过 1 秒)时段一直留着，期间交来的图像段照样关掉；回话一直没到时过 30 秒关掉并记一行；运行时停了(xrDown)时马上关；不是这次取用的回话不理', async () => {
  assert.ok(RETIRE_MS >= 5 * (EYE_WAIT_MS + EYE_COPY_MS), '兜底的时限远大于运行时读回一张图的时限');
  const slow = await eyeRig();
  slow.handle.release();
  slow.host.receive({ t: 'xrReleased', component: 'a', lease: 9 });
  slow.host.receive({ t: 'xrReleased', component: 'b', lease: 1 });
  for (let i = 0; i < 5; i++) {
    slow.native.timeout();
    await settle();
  }
  assert.ok(!slow.side.mem.closed, '过了 5 秒，运行时还没回话：段留着');
  const late = slow.side.sendEye(1, BOX, new Uint8Array(16));
  await settle();
  assert.ok(slow.native.closed.has(late), '这时才交来的图像段照样关掉');
  slow.host.receive({ t: 'xrReleased', component: 'a', lease: 1 });
  await settle();
  assert.ok(slow.side.mem.closed);
  assert.deepEqual([slow.native.misused, slow.logs], [[], []]);

  const timed = await eyeRig();
  timed.handle.release();
  const stuck = timed.side.sendEye(1, BOX, new Uint8Array(16), {}, false);
  timed.fire(RETIRE_MS);
  await settle();
  assert.ok(timed.side.mem.closed && timed.native.closed.has(stuck));
  assert.deepEqual(timed.logs.map(l => `${l.level} ${l.text}`), ['warn vr: the runtime did not confirm the release in 30 s, closing the channel']);
  timed.host.receive({ t: 'xrReleased', component: 'a', lease: 1 });
  assert.deepEqual(timed.native.misused, []);

  const down = await eyeRig();
  down.handle.release();
  down.host.receive({ t: 'xrDown', component: 'a', lease: 1 });
  await settle();
  assert.ok(down.side.mem.closed);
  down.fire(RETIRE_MS);
  assert.deepEqual(down.native.misused, []);
});

test('换段、运行时停下时：事件队列里还没读的图像段一并关掉', async () => {
  const { host, native, side } = await eyeRig();
  const unread = side.sendEye(5, BOX, new Uint8Array(16), {}, false);
  host.receive({ t: 'xrDown', component: 'a', lease: 1 });
  await settle();
  assert.ok(side.mem.closed && native.closed.has(unread));
  assert.deepEqual([native.images.size, native.misused], [0, []]);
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

  const odd = new Side(native);   // 段头的标记不对
  odd.mem.setU32(odd.at.header, 0);
  host.receive(odd.link('a'));
  await settle();
  assert.ok(odd.mem.closed);
  assert.ok(native.closed.has(odd.event));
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

test('读段时出错：记一行 warn，停心跳，等着的回空，把手停用这一段并告诉运行时放掉；段留到运行时回话，期间交来的图像段照样关掉；收尾完后用原来的选项自动重新取用，把手照旧有效', async () => {
  const { host, native, logs, beats, owner, posts, fire } = setup();
  const handle = host.serviceFor('a', owner).acquire({ spaces: ['raw'], frames: false });
  const seen: string[] = [];
  handle.onFrame(f => seen.push(`frame ${f.session}`));
  handle.onEvent(e => seen.push(e.kind));
  handle.image('dot', 1, 1, new Uint8Array(4));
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
  assert.deepEqual(logs.map(l => `${l.level} ${l.text}`), ['warn vr: channel failed: segment gone']);
  assert.equal(beats.length, 0);
  assert.equal(handle.session, 'off');
  assert.deepEqual(seen, ['frame tracking', 'frame off', 'disconnected'], '组件拿到没连着的快照和断开事件');
  assert.deepEqual(posts.at(-1), { t: 'xrRelease', component: 'a', lease: 1 });
  assert.ok(!side.mem.closed, '运行时回话之前段留着');
  // 段还读不了的时候醒来：不再记，照旧等
  side.frame(frameOf(3));
  await settle();
  assert.equal(logs.length, 1);
  side.mem.broken = false;
  handle.setLayers([layer('late')]);
  assert.deepEqual(side.desired?.layers, [], '停用的段不写');
  assert.equal(await handle.room(), null);
  // 运行时处理放掉之前交来的图像段
  const late = side.sendEye(7, BOX, new Uint8Array(16));
  await settle();
  assert.ok(native.closed.has(late));
  host.receive({ t: 'xrReleased', component: 'a', lease: 1 });
  await settle();
  assert.ok(side.mem.closed);
  assert.ok(native.closed.has(side.event));
  // 放掉的那一次取用迟到的段不用
  const stale = new Side(native);
  host.receive(stale.link('a'));
  await settle();
  assert.ok(native.closed.has(stale.mapping) && native.closed.has(stale.event));
  // 过 1 秒重新取用：新的取用编号、原来的选项
  assert.equal(posts.filter(p => p.t === 'xrAcquire').length, 1);
  fire(REACQUIRE_MS);
  assert.deepEqual(posts.at(-1), { t: 'xrAcquire', component: 'a', lease: 2, options: { spaces: ['raw'], frames: false, eyes: false } });
  const next = new Side(native);
  host.receive(next.link('a', 2));
  await settle();
  assert.deepEqual(next.desired?.layers.map(l => l.key), ['late'], '期望状态重写');
  assert.deepEqual(next.commands().map(c => c.kind), ['image'], '图像重新上传');
  next.frame(frameOf(5));
  await settle();
  assert.equal(handle.session, 'tracking');
  assert.equal(seen.at(-1), 'frame tracking');
  assert.equal(logs.length, 1);
  assert.deepEqual(native.misused, []);
});

// 让把手用着的段读不了一次，并让运行时回话
async function breakOnce(r: ReturnType<typeof setup>, side: Side, lease: number): Promise<void> {
  side.mem.broken = true;
  side.frame(frameOf(9));
  await settle();
  r.host.receive({ t: 'xrReleased', component: 'a', lease });
  await settle();
}

test('段接连读不了：重新取用前等的时间逐次加长，一分钟里第 3 次时不再取用并记一行 error；隔得久的不累计', async () => {
  assert.deepEqual([REACQUIRE_MS, BREAK_WINDOW_MS, BREAK_MAX], [1000, 60_000, 3]);
  const r = setup();
  const handle = r.host.serviceFor('a', r.owner).acquire();
  const acquires = (): number => r.posts.filter(p => p.t === 'xrAcquire').length;
  const first = new Side(r.native);
  r.host.receive(first.link('a', 1));
  await settle();
  await breakOnce(r, first, 1);
  r.fire(REACQUIRE_MS);
  assert.equal(acquires(), 2);
  const second = new Side(r.native);
  r.host.receive(second.link('a', 2));
  await settle();
  await breakOnce(r, second, 2);
  assert.deepEqual(r.timers.filter(t => !t.cancelled).map(t => t.ms), [2 * REACQUIRE_MS], '第二次等 2 秒');
  assert.equal(acquires(), 2);
  r.fire(2 * REACQUIRE_MS);
  assert.equal(acquires(), 3);
  const third = new Side(r.native);
  r.host.receive(third.link('a', 3));
  await settle();
  await breakOnce(r, third, 3);
  assert.deepEqual(r.timers.filter(t => !t.cancelled), [], '没有等着的重新取用');
  assert.equal(acquires(), 3, '不再取用');
  assert.deepEqual(r.logs.at(-1), { id: 'a', text: 'vr: channel failed 3 times in 60 s, not acquiring again', level: 'error' });
  assert.equal(handle.session, 'off');
  assert.ok(third.mem.closed);
  // 之后交来的段不用
  const late = new Side(r.native);
  r.host.receive(late.link('a', 3));
  await settle();
  assert.ok(r.native.closed.has(late.mapping));

  // 两次之间隔了一分钟以上：各算各的
  const q = setup();
  q.host.serviceFor('a', q.owner).acquire();
  for (const lease of [1, 2, 3, 4]) {
    const side = new Side(q.native);
    q.host.receive(side.link('a', lease));
    await settle();
    await breakOnce(q, side, lease);
    q.fire(REACQUIRE_MS);
    q.clock.ms += BREAK_WINDOW_MS;
  }
  assert.equal(q.posts.filter(p => p.t === 'xrAcquire').length, 5);
  assert.ok(q.logs.every(l => l.level === 'warn'));
});

test('段读不了之后组件主动放掉：不重新取用，收尾照常；运行时停下(xrDown)结束收尾的照样重新取用', async () => {
  const r = setup();
  const handle = r.host.serviceFor('a', r.owner).acquire();
  const side = new Side(r.native);
  r.host.receive(side.link('a'));
  await settle();
  side.mem.broken = true;
  side.frame(frameOf(2));
  await settle();
  handle.release();
  assert.equal(r.posts.filter(p => p.t === 'xrRelease').length, 1, '已经放掉过的那一次不再发');
  r.host.receive({ t: 'xrReleased', component: 'a', lease: 1 });
  await settle();
  assert.ok(side.mem.closed);
  r.fire(REACQUIRE_MS);
  assert.equal(r.posts.filter(p => p.t === 'xrAcquire').length, 1);

  // 等着重新取用时放掉：取消
  const w = setup();
  const waiting = w.host.serviceFor('a', w.owner).acquire();
  const one = new Side(w.native);
  w.host.receive(one.link('a'));
  await settle();
  await breakOnce(w, one, 1);
  waiting.release();
  w.fire(REACQUIRE_MS);
  assert.equal(w.posts.filter(p => p.t === 'xrAcquire').length, 1);

  // 运行时停下结束收尾
  const d = setup();
  d.host.serviceFor('a', d.owner).acquire();
  const two = new Side(d.native);
  d.host.receive(two.link('a'));
  await settle();
  two.mem.broken = true;
  two.frame(frameOf(2));
  await settle();
  d.host.receive({ t: 'xrDown', component: 'a', lease: 1 });
  await settle();
  assert.ok(two.mem.closed);
  d.fire(REACQUIRE_MS);
  assert.deepEqual(d.posts.at(-1), { t: 'xrAcquire', component: 'a', lease: 2, options: { spaces: ['standing'], frames: true, eyes: false } });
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

