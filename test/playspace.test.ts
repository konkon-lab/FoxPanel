// 游玩空间组件(components/playspace)：换算、拖动、高度切换和还原、对假 SteamVR 的调用。不加载 openvr_api.dll。

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPoint, IDENTITY, invert, mul, position, type Mat34, type Vec3 } from '../components/_shared/openvr/mat.ts';
import type { Handle, SpaceVr } from '../components/playspace/src/api.ts';
import { drag, rise, type Grips } from '../components/playspace/src/gesture.ts';
import { Room, type Frame, type FrameHand } from '../components/playspace/src/room.ts';
import { canSave, inReach, sameOrigin, shift, turnAbout, wallsAt, type Quad } from '../components/playspace/src/space.ts';
import { ROLE_LEFT } from '../components/playspace/src/vr.ts';

const DEG = Math.PI / 180;

function near(actual: ArrayLike<number>, expected: ArrayLike<number>, epsilon = 1e-6): void {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs((actual[i] ?? NaN) - (expected[i] ?? NaN)) <= epsilon, `第 ${i} 项：[${Array.from(actual).join(', ')}] 和 [${Array.from(expected).join(', ')}]`);
  }
}

// 起点：站立空间的原点在原始空间里转了 90 度、挪开
const ORIGIN: Mat34 = mul(shift([1, 0.2, -2]), turnAbout(90 * DEG, [0, 0, 0]));
const WALLS: Quad[] = [
  [[-1, 0, -1], [-1, 2.5, -1], [1, 2.5, -1], [1, 0, -1]],
  [[1, 0, -1], [1, 2.5, -1], [1, 2.5, 1], [1, 0, 1]],
];

// 假的 SteamVR：生效的配置、工作副本、预览；改配置、断开的调用按次序记在 calls 里
class FakeSpace implements SpaceVr {
  calls: string[] = [];
  live: { origin: Mat34 | null; walls: Quad[] } = { origin: ORIGIN, walls: WALLS };   // 生效的配置
  work: { origin: Mat34 | null; walls: Quad[] } = { origin: null, walls: [] };        // 工作副本
  preview = false;
  commits = true;                                  // 提交成不成功
  universe = 7n;
  queue: number[] = [];                            // 待取的事件
  devices = new Map<number, Mat34>();              // 有姿态的设备：序号 → 原始空间里的姿态
  down = new Set<string>();                        // 按着的键：「动作 输入源」
  broken = '';                                     // 不是空串时取姿态抛出这个错误
  noInput = false;                                 // 取句柄时抛出
  private readonly handles: string[] = [];

  shutdown(): void { this.calls.push('shutdown'); }
  poses(): (index: number) => { valid: boolean; mat: Mat34 } {
    if (this.broken) throw new Error(this.broken);
    return index => ({ valid: this.devices.has(index), mat: this.devices.get(index) ?? IDENTITY });
  }
  roleIndex(role: number): number { return role === ROLE_LEFT ? 1 : 2; }
  universeId(): bigint { return this.universe; }
  events(): number[] { return this.queue.splice(0); }
  handle(_kind: string, name: string): Handle {
    if (this.noInput) throw new Error('no input');
    return this.handles.push(name) - 1;
  }
  activate(): void { /* 动作集一直是最新的 */ }
  button(action: Handle, device: Handle): boolean {
    return this.down.has(`${this.handles[Number(action)]} ${this.handles[Number(device)]}`);
  }
  revert(): void {
    this.calls.push('revert');
    this.work = { ...this.live };
  }
  standing(): Mat34 | null { return this.work.origin; }
  bounds(): Quad[] { return this.work.walls; }
  setStanding(m: Mat34): void {
    this.calls.push('setStanding');
    this.work = { ...this.work, origin: m };
  }
  setBounds(quads: readonly Quad[]): void {
    this.calls.push('setBounds');
    this.work = { ...this.work, walls: [...quads] };
  }
  showPreview(): void {
    this.calls.push('show');
    this.preview = true;
  }
  hidePreview(): void {
    this.calls.push('hide');
    this.preview = false;
  }
  commit(): boolean {
    this.calls.push('commit');
    if (this.commits) this.live = { ...this.work };
    return this.commits;
  }
  // 取走到这时为止的调用
  taken(): string[] { return this.calls.splice(0); }
  get origin(): Mat34 {
    assert.ok(this.work.origin);
    return this.work.origin;
  }
}

const IDLE_HAND: FrameHand = { index: 0, mat: null, held: false };
const frame = (over: Partial<Frame> = {}): Frame => ({ universe: 7n, left: IDLE_HAND, right: IDLE_HAND, heightPressed: false, resetPressed: false, ...over });
const hand = (index: number, at: Vec3, held = true): FrameHand => ({ index, mat: shift(at), held });

// 一个已经连上假 SteamVR 的 Room
function rig(setup: (vr: FakeSpace) => void = () => undefined, options = { height: 0.5 }) {
  const vr = new FakeSpace();
  setup(vr);
  const logs: string[] = [];
  const room = new Room({ log: (text, level) => { logs.push(level ? `${level}: ${text}` : text); } }, options);
  const attached = room.attach(vr, vr.universe);
  return { vr, room, logs, attached };
}

// 工作副本里的原点相对 start 挪了多少(按 start 的轴)
const offset = (vr: FakeSpace, start: Mat34 = ORIGIN): Vec3 => position(mul(invert(start), vr.origin));

// 原始空间里的一面面墙
const rawWalls = (origin: Mat34, walls: readonly Quad[]): number[] => walls.flatMap(q => q.flatMap(c => applyPoint(origin, c)));

// ---------- 换算 ----------

test('换算：绕竖直轴转，从上往下看逆时针为正，过 pivot 的竖线上的点不动', () => {
  near(applyPoint(turnAbout(90 * DEG, [0, 0, 0]), [1, 5, 0]), [0, 5, -1]);
  near(applyPoint(turnAbout(90 * DEG, [2, 9, 3]), [2, 1, 3]), [2, 1, 3]);
  near(applyPoint(turnAbout(90 * DEG, [2, 9, 3]), [3, 1, 3]), [2, 1, 2]);
});

test('换算：墙换到新的原点下后，在原始空间里的位置不变', () => {
  const now = mul(shift([3, -1, 4]), mul(turnAbout(50 * DEG, [1, 1, 1]), ORIGIN));
  const walls = wallsAt({ origin: ORIGIN, bounds: WALLS }, now);
  near(rawWalls(now, walls), rawWalls(ORIGIN, WALLS));
  assert.notDeepEqual(walls, WALLS);
});

test('换算：同一个原点的误差范围，两个距离上限', () => {
  assert.ok(sameOrigin(ORIGIN, mul(shift([5e-7, 0, 0]), ORIGIN)));
  assert.ok(!sameOrigin(ORIGIN, mul(shift([5e-6, 0, 0]), ORIGIN)));
  assert.deepEqual([inReach(shift([0, 0, 8000])), inReach(shift([0, 0, 8000.1])), inReach(shift([6000, 0, 6000]))], [true, false, false]);
  assert.deepEqual([canSave(shift([100, 0, 0])), canSave(shift([100.1, 0, 0]))], [true, false]);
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

test('连上：撤销工作副本后读起点；读不到原点时不接管', () => {
  const { vr, attached } = rig();
  assert.equal(attached, true);
  assert.deepEqual(vr.taken(), ['revert']);
  const none = rig(v => { v.live = { origin: null, walls: [] }; });
  assert.equal(none.attached, false);
  none.room.detach(true);
  assert.deepEqual(none.vr.taken(), ['revert']);
});

test('挪动：新的原点和换算后的墙设进工作副本并预览，墙在真实房间里不动；挪回起点时撤销并关掉预览', () => {
  const { vr, room } = rig();
  room.frame(frame({ left: hand(1, [0, 1, 0]) }));
  vr.taken();
  room.frame(frame({ left: hand(1, [0.1, 1, 0]) }));
  assert.deepEqual(vr.taken(), ['setStanding', 'setBounds', 'show']);
  near(vr.origin, mul(shift([0.1, 0, 0]), ORIGIN));
  near(rawWalls(vr.origin, vr.work.walls), rawWalls(ORIGIN, WALLS));
  assert.equal(vr.live.origin, ORIGIN);
  room.frame(frame({ left: hand(1, [0, 1, 0]) }));
  assert.deepEqual(vr.taken(), ['revert', 'hide']);
  assert.equal(vr.origin, ORIGIN);
  assert.equal(vr.preview, false);
});

test('挪动：起点没有安全边界时不设边界', () => {
  const { vr, room } = rig(v => { v.live = { origin: ORIGIN, walls: [] }; });
  vr.taken();
  room.frame(frame({ heightPressed: true }));
  assert.deepEqual(vr.taken(), ['setStanding', 'show']);
});

test('手柄拖动：按下当帧仅记录位置，此后随手移动；松开后再次按下不发生跳变；跳变帧不移动，此后从新位置计算', () => {
  const { vr, room } = rig(v => { v.live = { origin: IDENTITY, walls: WALLS }; });
  const at = (x: number, held = true): void => room.frame(frame({ left: hand(1, [x, 1, 0], held) }));
  const x = (): number => offset(vr, IDENTITY)[0];
  at(0);
  assert.equal(vr.preview, false);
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
  assert.equal(vr.preview, true);
});

test('高度切换：开着时世界降低设置的高度，再按一次回去；还原时关掉', () => {
  const { vr, room } = rig(undefined, { height: 0.8 });
  room.frame(frame({ heightPressed: true }));
  near(position(vr.origin), [1, -0.6, -2]);
  assert.equal(vr.preview, true);
  room.frame(frame({ heightPressed: true }));
  assert.equal(vr.origin, ORIGIN);
  assert.equal(vr.preview, false);
  room.frame(frame({ heightPressed: true }));
  room.frame(frame({ left: hand(1, [0, 1, 0]) }));
  room.frame(frame({ left: hand(1, [0.2, 1, 0]) }));
  vr.taken();
  room.frame(frame({ resetPressed: true }));
  assert.deepEqual(vr.taken(), ['revert', 'hide']);
  assert.equal(vr.origin, ORIGIN);
  // 还原时高度切换关掉：再按是升高
  room.frame(frame({ heightPressed: true }));
  near(position(vr.origin), [1, -0.6, -2]);
});

test('上限：超出 8000 米的那次不做，连着超出只记一次日志；能挪了以后再超出时再记', () => {
  const far: Mat34 = shift([0, 0, -7999.8]);
  const { vr, room, logs } = rig(v => { v.live = { origin: far, walls: [] }; }, { height: 9000 });
  const at = (z: number): void => room.frame(frame({ left: hand(1, [0, 1, z]) }));
  at(0);
  vr.taken();
  at(-0.4);
  at(-0.8);
  assert.deepEqual(vr.taken(), []);
  assert.deepEqual(logs, ['warn: play space offset reached the limit']);
  at(-0.4);
  near(position(vr.origin), [0, 0, -7999.4]);
  room.frame(frame({ heightPressed: true }));
  near(position(vr.origin), [0, 0, -7999.4]);
  assert.equal(logs.length, 2);
});

test('断开：挪过且要保留时写进配置，否则撤销；都关掉预览', () => {
  const moved = (keep: boolean): ReturnType<typeof rig> => {
    const r = rig();
    r.room.frame(frame({ heightPressed: true }));
    r.vr.taken();
    r.room.detach(keep);
    return r;
  };
  const kept = moved(true);
  assert.deepEqual(kept.vr.taken(), ['setStanding', 'setBounds', 'commit', 'hide']);
  near(kept.vr.live.origin ?? [], mul(shift([0, -0.5, 0]), ORIGIN));
  near(rawWalls(kept.vr.live.origin ?? IDENTITY, kept.vr.live.walls), rawWalls(ORIGIN, WALLS));

  const dropped = moved(false);
  assert.deepEqual(dropped.vr.taken(), ['revert', 'hide']);
  assert.equal(dropped.vr.live.origin, ORIGIN);

  const untouched = rig();
  untouched.vr.taken();
  untouched.room.detach(true);
  assert.deepEqual(untouched.vr.taken(), ['revert', 'hide']);

  // 写不进去：撤销并记警告
  const refused = rig(v => { v.commits = false; });
  refused.room.frame(frame({ heightPressed: true }));
  refused.vr.taken();
  refused.room.detach(true);
  assert.deepEqual(refused.vr.taken(), ['setStanding', 'setBounds', 'commit', 'revert', 'hide']);
  assert.deepEqual(refused.logs, ['warn: play space offset could not be saved']);
});

test('断开：要保留但超过 100 米时撤销并记警告', () => {
  const { vr, room, logs } = rig(undefined, { height: 101 });
  room.frame(frame({ heightPressed: true }));
  assert.equal(vr.preview, true);
  vr.taken();
  room.detach(true);
  assert.deepEqual(vr.taken(), ['revert', 'hide']);
  assert.equal(vr.live.origin, ORIGIN);
  assert.deepEqual(logs, ['warn: play space offset is beyond 100 m, not saved']);
});

test('SteamVR 退出后：不再调它，按键不起作用', () => {
  const { vr, room } = rig();
  room.frame(frame({ heightPressed: true }));
  vr.taken();
  room.drop();
  room.frame(frame({ heightPressed: true, resetPressed: true }));
  room.detach(true);
  assert.deepEqual(vr.taken(), []);
});

test('追踪空间变更：关闭预览、放弃已有偏移，按新的起点重新开始；0 不计，初始为 0 时仅记录首次读取的值', () => {
  const { vr, room, logs } = rig();
  room.frame(frame({ heightPressed: true }));
  vr.taken();
  room.frame(frame({ universe: 0n }));
  room.frame(frame({ universe: 7n }));
  assert.deepEqual(vr.taken(), []);
  const next = shift([5, 0, 5]);
  vr.live = { origin: next, walls: [] };
  room.frame(frame({ universe: 8n }));
  assert.deepEqual(vr.taken(), ['hide', 'revert']);
  assert.equal(vr.origin, next);
  assert.deepEqual(logs, ['warn: tracking universe changed to 8, play space offset dropped']);
  // 高度切换也关掉了：再按是升高
  room.frame(frame({ universe: 8n, heightPressed: true }));
  near(position(vr.origin), [5, -0.5, 5]);

  const late = rig(v => { v.universe = 0n; });
  late.room.frame(frame({ universe: 0n, heightPressed: true }));
  late.vr.taken();
  late.room.frame(frame({ universe: 3n }));
  assert.deepEqual(late.vr.taken(), []);
  assert.equal(late.vr.preview, true);
  late.room.frame(frame({ universe: 4n }));
  assert.equal(late.vr.preview, false);
});

test('追踪空间换了、读不到新的起点：关掉预览，不再接管，抛出', () => {
  const { vr, room } = rig();
  room.frame(frame({ heightPressed: true }));
  vr.live = { origin: null, walls: [] };
  vr.taken();
  assert.throws(() => room.frame(frame({ universe: 8n })), /cannot read the play space origin/);
  assert.deepEqual(vr.taken(), ['hide', 'revert']);
  room.detach(true);
  assert.deepEqual(vr.taken(), []);
});
