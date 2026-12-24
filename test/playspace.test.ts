// 游玩空间组件(components/playspace)：换算、拖动、高度切换和还原、对假 ctx.xr 把手的指令、连上和断开、停下。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { MainContext, XrActionSet, XrActionValue, XrEvent, XrFrame, XrHand, XrHandle, XrOptions, XrRoom } from '@konkon-lab/foxpanel-sdk';
import { applyPoint, IDENTITY, invert, mul, position, type Mat34, type Vec3 } from '../components/_shared/mat.ts';
import { drag, rise, type Grips } from '../components/playspace/src/gesture.ts';
import { mount } from '../components/playspace/src/main.ts';
import { Room, type Frame, type FrameHand } from '../components/playspace/src/room.ts';
import { ACTION_SET, ACTIONS, Session } from '../components/playspace/src/session.ts';
import { canSave, inReach, matOf, sameOrigin, shift, startOf, turnAbout, type Quad } from '../components/playspace/src/space.ts';
import { configOf } from './component-config.ts';

const DEG = Math.PI / 180;

function near(actual: ArrayLike<number>, expected: ArrayLike<number>, epsilon = 1e-6): void {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs((actual[i] ?? NaN) - (expected[i] ?? NaN)) <= epsilon, `第 ${i} 项：[${Array.from(actual).join(', ')}] 和 [${Array.from(expected).join(', ')}]`);
  }
}

// 等指令的结果(微任务)都交回来
const flush = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });

// 起点：站立空间的原点在原始空间里转了 90 度、挪开；安全边界两面墙(原始空间里)
const ORIGIN: Mat34 = mul(shift([1, 0.2, -2]), turnAbout(90 * DEG, [0, 0, 0]));
const WALLS: Quad[] = [
  [[-1, 0, -1], [-1, 2.5, -1], [1, 2.5, -1], [1, 0, -1]],
  [[1, 0, -1], [1, 2.5, -1], [1, 2.5, 1], [1, 0, 1]],
];

interface Config { origin: Mat34 | null; walls: Quad[] }

const NO_VALUE: XrActionValue = { bound: true, down: false, changed: false, x: 0, y: 0, origin: 0 };

// 一只手这一帧：设备序号、原始空间里的位置(null = 追踪不正常)、按着的动作
interface HandSpec { index: number; at: Vec3 | null; down?: readonly string[] }

// 假的把手：生效的配置、工作副本、预览按运行时的规则演；空间配置的指令按次序记在 calls 里
class FakeXr implements XrHandle {
  calls: string[] = [];
  live: Config = { origin: ORIGIN, walls: WALLS };     // 生效的配置
  work: Config | null = null;                           // 工作副本；null = 和生效的一样
  previewing = false;
  commits = true;                                       // 写配置成不成功
  deferRoom = false;                                    // 读配置的结果等 answer() 才给
  hangCommit = false;                                   // 写配置的结果一直不来
  private waiting: (() => void)[] = [];
  sets: readonly XrActionSet[] = [];
  released = false;
  latest: XrFrame | null = null;
  private readonly frameFns = new Set<(frame: XrFrame) => void>();
  private readonly eventFns = new Set<(event: XrEvent) => void>();

  get session(): XrHandle['session'] { return this.latest?.session ?? 'off'; }
  get frame(): XrFrame | null { return this.latest; }
  onFrame(fn: (frame: XrFrame) => void): () => void {
    this.frameFns.add(fn);
    return () => { this.frameFns.delete(fn); };
  }
  onEvent(fn: (event: XrEvent) => void): () => void {
    this.eventFns.add(fn);
    return () => { this.eventFns.delete(fn); };
  }
  setLayers(): void { /* 不用悬浮层 */ }
  setActionSets(sets: readonly XrActionSet[]): void { this.sets = sets; }
  image(): void { /* 不用图像 */ }
  pulse(): void { /* 不振动 */ }
  hit(): Promise<null> { return Promise.resolve(null); }
  bindings(): void { /* 不开绑定界面 */ }
  eye(): Promise<null> { return Promise.resolve(null); }
  release(): void { this.released = true; }

  room(): Promise<XrRoom | null> {
    this.calls.push('room');
    const { origin, walls } = this.work ?? this.live;
    const found = origin && { standing: origin, bounds: walls };
    if (!this.deferRoom) return Promise.resolve(found);
    return new Promise(resolve => { this.waiting.push(() => resolve(found)); });
  }
  // 给出等着的读配置的结果
  answer(): void {
    for (const fn of this.waiting.splice(0)) fn();
  }
  preview(room: XrRoom): void {
    this.calls.push('preview');
    const kept = (this.work ?? this.live).walls;
    this.work = { origin: [...room.standing] as Mat34, walls: room.bounds.length > 0 ? room.bounds.map(q => q.map(c => [...c]) as Quad) : kept };
    this.previewing = true;
  }
  commit(): Promise<boolean> {
    this.calls.push('commit');
    if (this.hangCommit) return new Promise(() => undefined);
    if (this.commits) {
      if (this.work) this.live = this.work;
      this.work = null;
      this.previewing = false;
    }
    return Promise.resolve(this.commits);
  }
  revert(): void {
    this.calls.push('revert');
    this.work = null;
    this.previewing = false;
  }

  // 取走到这时为止的指令
  taken(): string[] { return this.calls.splice(0); }
  // 现在生效着的原点(预览着时是工作副本的)
  get origin(): Mat34 {
    const o = (this.work ?? this.live).origin;
    assert.ok(o);
    return o;
  }

  // 发一帧：两只手的姿态和按着的动作
  emit(hands: Partial<Record<XrHand, HandSpec | null>> = {}, session: XrFrame['session'] = 'tracking'): void {
    const pose = (h: HandSpec | null | undefined) => ({ valid: !!h?.at, mat: h?.at ? shift(h.at) : IDENTITY });
    const actions: Record<string, Record<XrHand, XrActionValue>> = {};
    for (const name of Object.values(ACTIONS)) {
      const value = (h: HandSpec | null | undefined): XrActionValue => ({ ...NO_VALUE, down: h?.down?.includes(name) === true });
      actions[name] = { left: value(hands.left), right: value(hands.right) };
    }
    const controller = (h: HandSpec | null | undefined) => (h ? { index: h.index, model: '', tip: null } : null);
    this.latest = {
      seq: (this.latest?.seq ?? 0) + 1, time: 0, hz: 90, session, headset: '', dashboard: false,
      poses: session === 'off' ? {} : { raw: { head: pose(null), left: pose(hands.left), right: pose(hands.right) } },
      controllers: { left: controller(hands.left), right: controller(hands.right) },
      actions, layers: {},
    };
    for (const fn of this.frameFns) fn(this.latest);
  }
  event(e: XrEvent): void {
    for (const fn of this.eventFns) fn(e);
  }
}

const IDLE_HAND: FrameHand = { index: -1, mat: null, held: false };
const frame = (over: Partial<Frame> = {}): Frame => ({ left: IDLE_HAND, right: IDLE_HAND, heightPressed: false, resetPressed: false, ...over });
const hand = (index: number, at: Vec3, held = true): FrameHand => ({ index, mat: shift(at), held });

// 一个已经读到起点的 Room
async function rig(setup: (xr: FakeXr) => void = () => undefined, options = { height: 0.5 }) {
  const xr = new FakeXr();
  setup(xr);
  const logs: string[] = [];
  // 手动的计时器：timers 里是还没到的(毫秒数和到时调的函数)
  const timers: { ms: number; fn: () => void }[] = [];
  const timer = (fn: () => void, ms: number): (() => void) => {
    const entry = { ms, fn };
    timers.push(entry);
    return () => { timers.splice(timers.indexOf(entry), 1); };
  };
  const room = new Room({ log: (text, level) => { logs.push(level ? `${level}: ${text}` : text); }, timer }, options, xr);
  const attached = await room.attach();
  return { xr, room, logs, attached, timers };
}

// 工作副本里的原点相对 start 挪了多少(按 start 的轴)
const offset = (xr: FakeXr, start: Mat34 = ORIGIN): Vec3 => position(mul(invert(start), xr.origin));

// ---------- 换算 ----------

test('换算：绕竖直轴转，从上往下看逆时针为正，过 pivot 的竖线上的点不动', () => {
  near(applyPoint(turnAbout(90 * DEG, [0, 0, 0]), [1, 5, 0]), [0, 5, -1]);
  near(applyPoint(turnAbout(90 * DEG, [2, 9, 3]), [2, 1, 3]), [2, 1, 3]);
  near(applyPoint(turnAbout(90 * DEG, [2, 9, 3]), [3, 1, 3]), [2, 1, 2]);
});

test('换算：同一个原点的误差范围，两个距离上限', () => {
  assert.ok(sameOrigin(ORIGIN, mul(shift([5e-7, 0, 0]), ORIGIN)));
  assert.ok(!sameOrigin(ORIGIN, mul(shift([5e-6, 0, 0]), ORIGIN)));
  assert.deepEqual([inReach(shift([0, 0, 8000])), inReach(shift([0, 0, 8000.1])), inReach(shift([6000, 0, 6000]))], [true, false, false]);
  assert.deepEqual([canSave(shift([100, 0, 0])), canSave(shift([100.1, 0, 0]))], [true, false]);
});

test('换算：运行时读到的配置换成起点；原点不是 12 个有限数时读不到，不合格的墙不要', () => {
  assert.deepEqual(startOf({ standing: ORIGIN, bounds: WALLS }), { origin: ORIGIN, bounds: WALLS });
  assert.equal(startOf(null), null);
  assert.equal(startOf({ standing: [1, 2, 3], bounds: [] }), null);
  assert.equal(matOf([...IDENTITY.slice(0, 11), NaN]), null);
  const odd = [[[0, 0, 0], [1, 0, 0], [1, 1, 0]], [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, NaN, 0]]] as const;
  assert.deepEqual(startOf({ standing: ORIGIN, bounds: [...odd, WALLS[0] ?? []] })?.bounds, [WALLS[0]]);
});

// ---------- 手势 ----------

const grips = (left: Vec3 | null, right: Vec3 | null): Grips => ({ left: left && { index: 1, at: left }, right: right && { index: 2, at: right } });

test('拖动：一只手按着时世界跟着手平移，上下也跟着', () => {
  near(drag(grips([0, 1, 0], null), grips([0.1, 1.2, -0.3], null)) ?? [], shift([0.1, 0.2, -0.3]));
  near(drag(grips(null, [0, 1, 0]), grips(null, [0.1, 1.2, -0.3])) ?? [], shift([0.1, 0.2, -0.3]));
});

test('拖动：按着的手变了(按下、松开、换手、换了设备)时不动', () => {
  const a: Vec3 = [0, 1, 0];
  const b: Vec3 = [0.1, 1, 0];
  for (const [from, to] of [[grips(null, null), grips(a, null)], [grips(a, null), grips(null, null)], [grips(a, null), grips(null, a)], [grips(a, null), grips(a, b)], [grips(a, b), grips(a, null)]] as const) {
    assert.equal(drag(from, to), null);
  }
  assert.equal(drag(grips(null, null), grips(null, null)), null);
  assert.equal(drag({ left: { index: 1, at: a }, right: null }, { left: { index: 4, at: b }, right: null }), null);
});

test('拖动：两只手按着时世界跟着中点平移，并按连线转过的角度绕中点转，方向和手一致', () => {
  // 两手从左右摆成从上往下看逆时针转了 40 度，中点同时挪 (0.1, 0.05, 0)；世界里贴着两手的点还贴着
  const before = grips([-0.2, 1, 0], [0.2, 1, 0]);
  const spin = mul(shift([0.1, 0.05, 0]), turnAbout(40 * DEG, [0, 1, 0]));
  const l = applyPoint(spin, [-0.2, 1, 0]);
  const r = applyPoint(spin, [0.2, 1, 0]);
  const motion = drag(before, grips(l, r));
  assert.ok(motion);
  near(motion, spin);
  assert.ok(r[2] < l[2]);   // 逆时针：右手转到远处(-Z)
  // 跨越 180 度分界时取较近的一侧
  const at = (deg: number): Grips => grips(applyPoint(turnAbout(deg * DEG, [0, 0, 0]), [-0.2, 1, 0]), applyPoint(turnAbout(deg * DEG, [0, 0, 0]), [0.2, 1, 0]));
  near(drag(at(175), at(185)) ?? [], turnAbout(10 * DEG, [0, 0, 0]));
});

test('拖动：两手一高一低也只绕竖直轴转；在水平面上几乎重合时只平移', () => {
  const tilted = drag(grips([-0.2, 1, 0], [0.2, 1, 0]), grips([-0.2, 0.9, 0], [0.2, 1.1, 0]));
  near(tilted ?? [], IDENTITY);
  near(drag(grips([0, 1, 0], [0.01, 1.4, 0]), grips([0.1, 1, 0], [0.1, 1.4, 0.01])) ?? [], shift([0.095, 0, 0.005]));
});

test('拖动：一帧里有一只手挪了超过 0.5 米时不动', () => {
  assert.equal(drag(grips([0, 1, 0], null), grips([0.51, 1, 0], null)), null);
  assert.ok(drag(grips([0, 1, 0], null), grips([0.49, 1, 0], null)));
  assert.equal(drag(grips([0, 1, 0], null), grips([0, 1.6, 0], null)), null);
  // 中点只挪了 0.3 米，右手挪了 0.6 米
  assert.equal(drag(grips([0, 1, 0], [0.4, 1, 0]), grips([0, 1, 0], [1, 1, 0])), null);
});

test('高度切换：视角升高等于世界下降', () => {
  near(rise(0.5), shift([0, -0.5, 0]));
  near(rise(-0.3), shift([0, 0.3, 0]));
});

// ---------- Room ----------

test('连上：工作副本还原后读起点；读不到原点时不接管；读的结果到之前断开了的不用', async () => {
  const { xr, room, attached } = await rig();
  assert.equal(attached, 'ok');
  assert.equal(room.attached, true);
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  const none = await rig(v => { v.live = { origin: null, walls: [] }; });
  assert.equal(none.attached, 'missing');
  assert.equal(none.room.attached, false);
  await none.room.detach(true);
  assert.deepEqual(none.xr.taken(), ['revert', 'room']);
  const late = new Room({ log: () => undefined }, { height: 0.5 }, new FakeXr());
  const pending = late.attach();
  late.drop();
  assert.equal(await pending, 'stale');
  assert.equal(late.attached, false);
});

test('挪动：新的原点和起点的墙(原始空间里)交给预览，生效的配置不动；挪回起点时还原', async () => {
  const { xr, room } = await rig();
  room.frame(frame({ left: hand(1, [0, 1, 0]) }));
  xr.taken();
  room.frame(frame({ left: hand(1, [0.1, 1, 0]) }));
  assert.deepEqual(xr.taken(), ['preview']);
  near(xr.origin, mul(shift([0.1, 0, 0]), ORIGIN));
  assert.deepEqual(xr.work?.walls, WALLS);
  assert.equal(xr.live.origin, ORIGIN);
  room.frame(frame({ left: hand(1, [0, 1, 0]) }));
  assert.deepEqual(xr.taken(), ['revert']);
  assert.equal(xr.origin, ORIGIN);
  assert.equal(xr.previewing, false);
});

test('手柄拖动：按下当帧仅记录位置，此后随手移动；松开后再次按下不发生跳变；跳变帧不移动，此后从新位置计算', async () => {
  const { xr, room } = await rig(v => { v.live = { origin: IDENTITY, walls: WALLS }; });
  const at = (x: number, held = true): void => room.frame(frame({ left: hand(1, [x, 1, 0], held) }));
  const x = (): number => offset(xr, IDENTITY)[0];
  at(0);
  assert.equal(xr.previewing, false);
  at(0.1);
  near([x()], [0.1]);
  at(0.4, false);
  at(0.3);
  near([x()], [0.1]);
  at(0.35);
  near([x()], [0.15]);
  at(1.5);
  near([x()], [0.15]);
  at(1.6);
  near([x()], [0.25]);
  // 追踪丢失后恢复：重新记录位置
  room.frame(frame({ left: { index: 1, mat: null, held: true } }));
  at(1.2);
  near([x()], [0.25]);
  assert.equal(xr.previewing, true);
});

test('高度切换：开着时世界降低设置的高度，再按一次回去；还原时关掉', async () => {
  const { xr, room } = await rig(undefined, { height: 0.8 });
  room.frame(frame({ heightPressed: true }));
  near(position(xr.origin), [1, -0.6, -2]);
  assert.equal(xr.previewing, true);
  room.frame(frame({ heightPressed: true }));
  assert.equal(xr.origin, ORIGIN);
  assert.equal(xr.previewing, false);
  room.frame(frame({ heightPressed: true }));
  room.frame(frame({ left: hand(1, [0, 1, 0]) }));
  room.frame(frame({ left: hand(1, [0.2, 1, 0]) }));
  xr.taken();
  room.frame(frame({ resetPressed: true }));
  assert.deepEqual(xr.taken(), ['revert']);
  assert.equal(xr.origin, ORIGIN);
  // 还原时高度切换关掉：再按是升高
  room.frame(frame({ heightPressed: true }));
  near(position(xr.origin), [1, -0.6, -2]);
});

test('上限：超出 8000 米的那次不做，连着超出只记一次日志；能挪了以后再超出时再记', async () => {
  const far: Mat34 = shift([0, 0, -7999.8]);
  const { xr, room, logs } = await rig(v => { v.live = { origin: far, walls: [] }; }, { height: 9000 });
  const at = (z: number): void => room.frame(frame({ left: hand(1, [0, 1, z]) }));
  at(0);
  xr.taken();
  at(-0.4);
  at(-0.8);
  assert.deepEqual(xr.taken(), []);
  assert.deepEqual(logs, ['warn: play space offset reached the limit']);
  at(-0.4);
  near(position(xr.origin), [0, 0, -7999.4]);
  room.frame(frame({ heightPressed: true }));
  near(position(xr.origin), [0, 0, -7999.4]);
  assert.equal(logs.length, 2);
});

test('停下：挪过且要保留时核对配置没被改过再写进去，否则还原；没挪过时不发指令', async () => {
  const moved = async (keep: boolean, setup?: (xr: FakeXr) => void, options?: { height: number }) => {
    const r = await rig(setup, options);
    r.room.frame(frame({ heightPressed: true }));
    r.xr.taken();
    await r.room.detach(keep);
    return r;
  };
  const kept = await moved(true);
  assert.deepEqual(kept.xr.taken(), ['revert', 'room', 'preview', 'commit']);
  near(kept.xr.live.origin ?? [], mul(shift([0, -0.5, 0]), ORIGIN));
  assert.deepEqual(kept.xr.live.walls, WALLS);
  assert.equal(kept.xr.previewing, false);
  assert.equal(kept.room.attached, false);

  const dropped = await moved(false);
  assert.deepEqual(dropped.xr.taken(), ['revert']);
  assert.equal(dropped.xr.live.origin, ORIGIN);

  const untouched = await rig();
  untouched.xr.taken();
  await untouched.room.detach(true);
  assert.deepEqual(untouched.xr.taken(), []);

  // 写不进去：还原并记警告
  const refused = await moved(true, v => { v.commits = false; });
  assert.deepEqual(refused.xr.taken(), ['revert', 'room', 'preview', 'commit', 'revert']);
  assert.deepEqual(refused.logs, ['warn: play space offset could not be saved']);
  assert.equal(refused.xr.previewing, false);

  // 超过 100 米：不读配置，还原并记警告
  const beyond = await moved(true, undefined, { height: 101 });
  assert.deepEqual(beyond.xr.taken(), ['revert']);
  assert.deepEqual(beyond.logs, ['warn: play space offset is beyond 100 m, not saved']);

  // 连接期间配置已被别的程序改过：不覆盖
  const changed = await rig();
  changed.room.frame(frame({ heightPressed: true }));
  const live = { origin: shift([2, 0, 3]), walls: WALLS.slice(0, 1) };
  changed.xr.live = live;
  changed.xr.taken();
  await changed.room.detach(true);
  assert.deepEqual(changed.xr.taken(), ['revert', 'room', 'revert']);
  assert.equal(changed.xr.live, live);
  assert.equal(changed.xr.previewing, false);
  assert.deepEqual(changed.logs, ['warn: play space configuration changed, offset not saved']);

  // 读出的生效配置就是预览中的原点和边界：照样写
  const same = await rig();
  same.room.frame(frame({ heightPressed: true }));
  same.xr.live = { ...same.xr.live, origin: same.xr.origin };
  same.xr.taken();
  await same.room.detach(true);
  assert.deepEqual(same.xr.taken(), ['revert', 'room', 'preview', 'commit']);
  assert.equal(same.timers.length, 0);
});

test('停下时保存有总时限 3 秒：读配置或写配置的结果没在时限内到就停止等待，还原并记警告；读配置没到时不发写配置', async () => {
  const unread = await rig();
  unread.room.frame(frame({ heightPressed: true }));
  unread.xr.deferRoom = true;
  unread.xr.taken();
  const reading = unread.room.detach(true);
  await flush();
  assert.deepEqual(unread.timers.map(t => t.ms), [3000]);
  unread.timers[0]?.fn();
  await reading;
  unread.xr.answer();
  await flush();
  assert.deepEqual(unread.xr.taken(), ['revert', 'room', 'revert']);
  assert.deepEqual(unread.logs, ['warn: play space configuration was not read in time, offset not saved']);

  const unsaved = await rig(v => { v.hangCommit = true; });
  unsaved.room.frame(frame({ heightPressed: true }));
  unsaved.xr.taken();
  const saving = unsaved.room.detach(true);
  await flush();
  assert.deepEqual(unsaved.timers.map(t => t.ms), [3000]);
  unsaved.timers[0]?.fn();
  await saving;
  assert.deepEqual(unsaved.xr.taken(), ['revert', 'room', 'preview', 'commit', 'revert']);
  assert.deepEqual(unsaved.logs, ['warn: play space offset was not saved in time']);
});

test('空间配置变化的通知：原点或边界变了时舍弃偏移，以新配置为起点；没变时偏移保持，读到结果后恢复预览', async () => {
  const { xr, room, logs } = await rig();
  room.frame(frame({ heightPressed: true }));
  xr.taken();
  // 配置没变：还原、读，结果到了再恢复预览
  await room.recheck(false);
  assert.deepEqual(xr.taken(), ['revert', 'room', 'preview']);
  near(offset(xr), [0, -0.5, 0]);
  assert.equal(xr.previewing, true);
  assert.deepEqual(logs, []);
  // 重新居中：原点变了，旧的偏移不预览
  const next = shift([2, 0, 3]);
  xr.live = { origin: next, walls: WALLS };
  xr.taken();
  await room.recheck(false);
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.equal(xr.previewing, false);
  assert.deepEqual(logs, ['warn: play space configuration changed, offset dropped']);
  room.frame(frame({ heightPressed: true }));
  near(position(xr.origin), [2, -0.5, 3]);
  // 只有边界变了
  room.frame(frame({ resetPressed: true }));
  xr.live = { origin: next, walls: WALLS.slice(0, 1) };
  await room.recheck(false);
  room.frame(frame({ heightPressed: true }));
  assert.equal(xr.work?.walls.length, 1);
  // 没挪过、配置没变时不预览
  const idle = await rig();
  idle.xr.taken();
  await idle.room.recheck(false);
  assert.deepEqual(idle.xr.taken(), ['revert', 'room']);
  // 读不到新的原点：不再接管
  idle.xr.live = { origin: null, walls: [] };
  await idle.room.recheck(false);
  assert.equal(idle.room.attached, false);
  idle.room.frame(frame({ heightPressed: true }));
  assert.equal(idle.xr.previewing, false);
});

test('重新读配置期间：挪动照常记下但不预览，结果到了配置没变时按最新的原点恢复预览，变了时舍弃', async () => {
  const { xr, room } = await rig();
  room.frame(frame({ heightPressed: true }));
  xr.deferRoom = true;
  xr.taken();
  const pending = room.recheck(false);
  room.frame(frame({ left: hand(1, [0, 1, 0]) }));
  room.frame(frame({ left: hand(1, [0.1, 1, 0]) }));
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.equal(xr.previewing, false);
  xr.answer();
  await pending;
  assert.deepEqual(xr.taken(), ['preview']);
  near(xr.origin, mul(shift([0.1, -0.5, 0]), ORIGIN));

  const next = shift([2, 0, 3]);
  xr.live = { origin: next, walls: WALLS };
  const changing = room.recheck(false);
  room.frame(frame({ left: hand(1, [0.3, 1, 0]) }));
  xr.answer();
  await changing;
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.equal(xr.previewing, false);
});

test('重新读配置期间停下并保留：不等这次读取的结果，核对后预览并写进配置；结果随后到达时不再发指令', async () => {
  const { xr, room, logs } = await rig();
  room.frame(frame({ heightPressed: true }));
  xr.deferRoom = true;
  xr.taken();
  const pending = room.recheck(false);
  xr.deferRoom = false;                                   // 停下时的读取先有结果
  await room.detach(true);
  assert.deepEqual(xr.taken(), ['revert', 'room', 'revert', 'room', 'preview', 'commit']);
  near(xr.live.origin ?? [], mul(shift([0, -0.5, 0]), ORIGIN));
  assert.equal(xr.previewing, false);
  xr.answer();
  await pending;
  assert.deepEqual([xr.taken(), logs], [[], []]);
});

test('没挪过时配置变了、追踪空间换了：以新配置为起点，不记警告；读取期间挪了的记警告', async () => {
  const { xr, room, logs } = await rig();
  const next = shift([2, 0, 3]);
  xr.live = { origin: next, walls: WALLS };
  await room.recheck(false);
  await room.recheck(true);
  assert.deepEqual(logs, []);
  room.frame(frame({ heightPressed: true }));
  near(position(xr.origin), [2, -0.5, 3]);
  room.frame(frame({ resetPressed: true }));

  xr.live = { origin: ORIGIN, walls: WALLS };
  xr.deferRoom = true;
  const pending = room.recheck(false);
  room.frame(frame({ heightPressed: true }));
  xr.answer();
  await pending;
  assert.deepEqual(logs, ['warn: play space configuration changed, offset dropped']);
});

test('追踪空间换了：配置没变也舍弃偏移、按新的起点重新开始，高度切换关掉', async () => {
  const { xr, room, logs } = await rig();
  room.frame(frame({ heightPressed: true }));
  xr.taken();
  await room.recheck(true);
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.deepEqual(logs, ['warn: tracking universe changed, play space offset dropped']);
  assert.equal(xr.previewing, false);
  room.frame(frame({ heightPressed: true }));
  near(position(xr.origin), [1, -0.3, -2]);
});

test('断开后：不再发指令，按键不起作用；断开前发出的读取的结果不用', async () => {
  const { xr, room } = await rig();
  room.frame(frame({ heightPressed: true }));
  xr.taken();
  const pending = room.recheck(false);
  xr.live = { origin: shift([2, 0, 3]), walls: WALLS };
  room.drop();
  await pending;
  room.frame(frame({ heightPressed: true, resetPressed: true }));
  await room.detach(true);
  assert.deepEqual(xr.taken(), ['revert', 'room']);
});

// ---------- 连上和断开 ----------

function sessionRig(over: { keep?: boolean; setup?: (xr: FakeXr) => void } = {}) {
  const xr = new FakeXr();
  over.setup?.(xr);
  const logs: string[] = [];
  const log = (text: string, level?: string): void => { logs.push(level ? `${level}: ${text}` : text); };
  const clock = { now: 10_000 };
  const room = new Room({ log }, { height: 0.5 }, xr);
  const session = new Session({ log, room, keep: over.keep ?? false, now: () => clock.now }, xr);
  session.start();
  return { xr, logs, clock, session, room };
}

test('连上：动作集以优先级 0 激活；第一帧连着的快照时读起点，之后的帧交给 Room', async () => {
  const { xr, logs, room } = sessionRig();
  assert.deepEqual(xr.sets, [{ name: ACTION_SET, block: false }]);
  xr.emit({}, 'off');
  assert.deepEqual([xr.taken(), logs], [[], []]);
  xr.emit();
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.deepEqual(logs, ['steamvr connected']);
  xr.emit();
  assert.deepEqual(xr.taken(), []);
  await flush();
  assert.equal(room.attached, true);
  xr.emit({ left: { index: 1, at: [0, 1, 0], down: [ACTIONS.height] } });
  assert.deepEqual(xr.taken(), ['preview']);
});

test('连上：读不到原点时只记一次，隔 5 秒再读，读到后接管', async () => {
  const { xr, logs, clock, room } = sessionRig({ setup: v => { v.live = { origin: null, walls: [] }; } });
  xr.emit();
  await flush();
  assert.deepEqual(logs, ['steamvr connected', 'warn: cannot read the play space origin']);
  xr.taken();
  clock.now += 4999;
  xr.emit();
  assert.deepEqual(xr.taken(), []);
  clock.now += 1;
  xr.emit();
  await flush();
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.equal(logs.length, 2);
  xr.live = { origin: ORIGIN, walls: WALLS };
  clock.now += 5000;
  xr.emit();
  await flush();
  assert.equal(room.attached, true);
});

test('连上：断开后的新连接里读不到原点时再记一次', async () => {
  const { xr, logs } = sessionRig({ setup: v => { v.live = { origin: null, walls: [] }; } });
  xr.emit();
  await flush();
  xr.emit({}, 'off');
  xr.emit();
  await flush();
  assert.deepEqual(logs, [
    'steamvr connected', 'warn: cannot read the play space origin', 'steamvr disconnected', 'steamvr connected', 'warn: cannot read the play space origin',
  ]);
});

test('每帧：两只手的拖动键、原始空间里的姿态交给 Room；切换高度和还原只认按下的那一帧', async () => {
  const { xr } = sessionRig({ setup: v => { v.live = { origin: IDENTITY, walls: [] }; } });
  xr.emit();
  await flush();
  xr.emit({ right: { index: 2, at: [0, 1, 0], down: [ACTIONS.drag] } });
  xr.emit({ right: { index: 2, at: [0.2, 1, 0], down: [ACTIONS.drag] } });
  near(offset(xr, IDENTITY), [0.2, 0, 0]);
  // 追踪不正常的手不拖
  xr.emit({ right: { index: 2, at: null, down: [ACTIONS.drag] } });
  xr.emit({ right: { index: 2, at: [0.5, 1, 0], down: [ACTIONS.drag] } });
  near(offset(xr, IDENTITY), [0.2, 0, 0]);
  const left = (down: string[]): void => xr.emit({ left: { index: 1, at: [0, 1, 0], down } });
  for (let i = 0; i < 4; i++) left([ACTIONS.height]);
  near(offset(xr, IDENTITY), [0.2, -0.5, 0]);
  left([]);
  for (let i = 0; i < 3; i++) xr.emit({ right: { index: 2, at: [0, 1, 0], down: [ACTIONS.height] } });
  near(offset(xr, IDENTITY), [0.2, 0, 0]);
  assert.equal(xr.previewing, true);
  left([ACTIONS.reset]);
  assert.equal(xr.previewing, false);
  assert.equal(xr.origin, IDENTITY);
});

test('事件：重新居中、房间设置写入、事件丢了时重新读配置，1 秒内的多次合成一次；追踪空间换了时下一帧就读', async () => {
  const { xr, clock, logs } = sessionRig();
  xr.emit();
  await flush();
  xr.taken();
  xr.event({ kind: 'standingReset' });
  xr.emit();
  await flush();
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  const raise = (): void => {
    xr.emit({ left: { index: 1, at: [0, 1, 0], down: [ACTIONS.height] } });
    xr.emit();
    xr.taken();
  };
  raise();
  xr.live = { origin: shift([2, 0, 3]), walls: WALLS };
  xr.event({ kind: 'roomSetup' });
  xr.event({ kind: 'overflow' });
  xr.emit();
  assert.deepEqual(xr.taken(), []);
  clock.now += 1000;
  xr.emit();
  await flush();
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.equal(logs.at(-1), 'warn: play space configuration changed, offset dropped');
  raise();
  xr.event({ kind: 'universe' });
  xr.emit();
  await flush();
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.equal(logs.at(-1), 'warn: tracking universe changed, play space offset dropped');
});

test('断开：舍弃这次连接，不再发指令；再连上时重新读起点', async () => {
  const { xr, logs, room } = sessionRig({ keep: true });
  xr.emit();
  await flush();
  xr.emit({ left: { index: 1, at: [0, 1, 0], down: [ACTIONS.height] } });
  xr.taken();
  xr.event({ kind: 'disconnected' });
  xr.emit({}, 'off');
  assert.equal(room.attached, false);
  assert.equal(logs.at(-1), 'steamvr disconnected');
  assert.equal(logs.filter(l => l === 'steamvr disconnected').length, 1);
  assert.deepEqual(xr.taken(), []);
  xr.emit();
  await flush();
  assert.deepEqual(xr.taken(), ['revert', 'room']);
  assert.equal(room.attached, true);
});

test('停下：按设置还原或保留，之后的帧不处理', async () => {
  const { xr, session } = sessionRig({ keep: true });
  xr.emit();
  await flush();
  xr.emit({ left: { index: 1, at: [0, 1, 0], down: [ACTIONS.height] } });
  xr.taken();
  await session.stop();
  assert.deepEqual(xr.taken(), ['revert', 'room', 'preview', 'commit']);
  near(position(mul(invert(ORIGIN), xr.live.origin ?? IDENTITY)), [0, -0.5, 0]);
  xr.emit({ left: { index: 1, at: [0, 1, 0], down: [ACTIONS.reset] } });
  assert.deepEqual(xr.taken(), []);
});

// ---------- 动作清单和入口 ----------

test('动作清单：动作集和动作的名字与代码里的一致、在本组件自己的前缀下，每种语言都有名字；别的组件没有同名的动作集', () => {
  const read = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));
  const components = path.resolve(import.meta.dirname, '..', 'components');
  const manifest = read(path.join(components, 'playspace', 'vr', 'actions.json')) as {
    actions: { name: string }[]; action_sets: { name: string }[]; localization: Record<string, string>[];
  };
  const names = Object.values<string>(ACTIONS).sort();
  assert.equal(ACTION_SET, '/actions/playspace');
  assert.deepEqual(manifest.actions.map(a => a.name).sort(), names);
  assert.deepEqual(manifest.action_sets.map(s => s.name), [ACTION_SET]);
  for (const name of names) assert.ok(name.startsWith(`${ACTION_SET}/in/`), name);
  for (const texts of manifest.localization) assert.deepEqual(Object.keys(texts).sort(), [ACTION_SET, ...names, 'language_tag'].sort());
  assert.equal(fs.existsSync(path.join(components, 'playspace', 'vr', 'manifest.vrmanifest')), false);
  for (const dir of fs.readdirSync(components)) {
    const file = path.join(components, dir, 'vr', 'actions.json');
    if (dir === 'playspace' || !fs.existsSync(file)) continue;
    const sets = (read(file) as { action_sets: { name: string }[] }).action_sets.map(s => s.name.toLowerCase());
    assert.ok(!sets.includes(ACTION_SET), dir);
  }
});

// 以清单的默认设置叠上 over 装配组件；asked 记录取用运行时的选项，cleanups 是卸载时的清理函数
function mountWith(over: Record<string, unknown>) {
  const xr = new FakeXr();
  const asked: (XrOptions | undefined)[] = [];
  const cleanups: (() => unknown)[] = [];
  const ctx = {
    config: configOf('components/playspace', over), log: () => undefined,
    xr: { acquire: (options?: XrOptions) => { asked.push(options); return xr; } },
    effect: (run: () => () => unknown) => { cleanups.push(run()); },
  };
  mount(ctx as unknown as MainContext);
  return { xr, asked, cleanups };
}

test('入口：设置 keepOnExit 开启时，卸载时把挪过的原点写进配置；关闭时还原', async () => {
  for (const keepOnExit of [true, false]) {
    const { xr, cleanups } = mountWith({ keepOnExit });
    xr.emit();
    await flush();
    xr.emit({ left: { index: 1, at: [0, 1, 0], down: [ACTIONS.height] } });
    xr.taken();
    await Promise.all(cleanups.map(stop => stop()));
    assert.equal(xr.taken().includes('commit'), keepOnExit);
  }
});

test('入口：要原始空间的姿态和每帧的快照，按设置的高度挪；卸载时还原后才放掉', async () => {
  const { xr, asked, cleanups } = mountWith({ height: 0.3 });
  assert.deepEqual(asked, [{ spaces: ['raw'], frames: true }]);
  xr.emit();
  await flush();
  xr.emit({ left: { index: 1, at: [0, 1, 0], down: [ACTIONS.height] } });
  near(offset(xr), [0, -0.3, 0]);
  xr.taken();
  const done = Promise.all(cleanups.map(stop => stop()));
  assert.deepEqual(xr.taken(), ['revert']);
  await done;
  assert.equal(xr.released, true);
});
