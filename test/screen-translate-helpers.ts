// 截图翻译组件测试的公共部分：姿态、手动推进的时钟、假的 ctx.xr(把手、头显和手柄、眼睛图像)、接在它上面的会话及假的译文页。

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type {
  CanvasFeed, Locale, PanelPageState, XrActionSet, XrActionValue, XrBox, XrDevice, XrEvent, XrEye, XrEyeImage, XrFrame, XrHand, XrHandle, XrHit, XrLayer,
  XrLayerState, XrOptions, XrRoom, XrService, XrSession,
} from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import { IDENTITY, type Mat34 } from '../components/_shared/mat.ts';
import { frameRect, type EyeView, type Rect } from '../components/screen-translate/src/frame.ts';
import type { GestureEvent } from '../components/screen-translate/src/gesture.ts';
import { ACTION_FRAME, ACTION_SET, ACTION_SHOOT, ACTION_SQUEEZE, Session } from '../components/screen-translate/src/session.ts';
import { readSettings as narrow, type Framing, type Settings } from '../components/screen-translate/src/settings.ts';
import type { ShotFault, ShotState } from '../components/screen-translate/src/state.ts';
import { configOf } from './component-config.ts';

export type Side = XrHand;

// 像宿主那样以清单的默认值补全 config 再收窄
export const readSettings = (config: Readonly<Record<string, unknown>>, locale: Locale): Settings =>
  narrow(configOf('components/screen-translate', config), locale);

// 本次截图失败的原因；没有失败时为 null
export const faultOf = (shot: ShotState): ShotFault | null => (shot.phase === 'failed' ? shot.fault : null);
// 本次截图各段的译文；没有译文的为 null
export const translationsOf = (shot: ShotState): (string | null)[] => shot.items.map(i => (i.status === 'done' ? i.translated : null));

export const near = (a: readonly number[], b: readonly number[], eps = 1e-9): void => {
  assert.equal(a.length, b.length);
  a.forEach((v, i) => assert.ok(Math.abs(v - (b[i] ?? NaN)) < eps, `[${a.join(', ')}] ≠ [${b.join(', ')}]`));
};

// 不带旋转、放在 (x, y, z) 的姿态(朝 -Z 看)
export const at = (x: number, y: number, z: number): Mat34 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];

// 可重复的伪随机数，0–1
export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// performance.now 换成手动走的时钟(ms)
export function fakeClock(t: TestContext): { now: number } {
  const clock = { now: 1000 };
  t.mock.method(performance, 'now', () => clock.now);
  return clock;
}

export const APP = 'yanuo.screen-translate';   // 组件 id
export const TICK = 10;                        // 刷新率 100 Hz 时一帧的毫秒数
export const GRIP = 900;                       // 握把这个按键的标识(动作的 origin)
export const HEAD = at(0, 1.6, 0);
// 两只手举在面前 0.4 米处：左手在左下、右手在右上，定出宽 0.3 米、高 0.2 米的取景矩形
export const LEFT = at(-0.15, 1.5, -0.4);
export const RIGHT = at(0.15, 1.7, -0.4);

// 头和两只手在默认位置时的取景矩形
export function defaultRect(): Rect {
  const rect = frameRect(HEAD, LEFT, RIGHT);
  assert.ok(rect);
  return rect;
}

// 等待队列中的 promise 回调全部执行完毕
export const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 测试里的眼睛图像：width × height，像素 (x, y) 的红是 x 的低 8 位、绿是 y 的低 8 位、蓝是 0、不透明
export function testImage(width: number, height: number): Bitmap {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set([x & 0xff, y & 0xff, 0, 0xff], (y * width + x) * 4);
  }
  return { width, height, rgba };
}

// 一次读回眼睛图像的请求
export interface EyeAsk {
  eye: XrEye;
  box: XrBox;
}

// 假的眼睛图像：两只眼共用一张图像；每次读回取请求时的头显姿态，读回的结果在下一轮微任务里给出(held 为真时等 flush)
export class FakeEyes {
  image: Bitmap = testImage(200, 200);
  closedEyes: readonly XrEye[] = [];       // 始终给不出图像的眼睛
  unready = 0;                             // 此后若干次读回给不出图像
  held = false;                            // 为真时读回一直不回，直到 flush
  head: Mat34 | null = IDENTITY;           // 读回时头显的姿态；null = 无效
  onRead: (eye: XrEye) => void = () => {}; // 每次读回之前调用；在此更换图像可模拟画面在两次读回之间更新
  readonly frustums: Record<XrEye, XrEyeImage['frustum']> = {
    0: { left: -1, right: 1, top: -1, bottom: 1 },
    1: { left: -1, right: 1, top: -1, bottom: 1 },
  };
  readonly eyeToHead: Record<XrEye, Mat34> = { 0: IDENTITY, 1: IDENTITY };
  readonly asks: EyeAsk[] = [];            // 各次请求，按次序
  private readonly waiting: (() => void)[] = [];

  // 读回一块：图像给不出、区域不在图像里时为 null
  read(eye: XrEye, box: XrBox): Promise<XrEyeImage | null> {
    this.asks.push({ eye, box });
    this.onRead(eye);
    const result = this.cut(eye, box);
    if (!this.held) return Promise.resolve(result);
    return new Promise(resolve => this.waiting.push(() => resolve(result)));
  }

  // 让等着的读回都回来
  flush(): void {
    for (const fn of this.waiting.splice(0)) fn();
  }

  private cut(eye: XrEye, box: XrBox): XrEyeImage | null {
    if (this.closedEyes.includes(eye)) return null;
    if (this.unready > 0) {
      this.unready--;
      return null;
    }
    const source = this.image;
    const { left, top, right, bottom } = box;
    const inside = [left, top, right, bottom].every(Number.isInteger) && left >= 0 && top >= 0 && right > left && bottom > top && right <= source.width && bottom <= source.height;
    if (!inside) return null;
    const width = right - left;
    const rgba = new Uint8Array(width * (bottom - top) * 4);
    for (let y = top; y < bottom; y++) rgba.set(source.rgba.subarray((y * source.width + left) * 4, (y * source.width + right) * 4), (y - top) * width * 4);
    return {
      eye, box, rgba, width: source.width, height: source.height, frustum: { ...this.frustums[eye] }, eyeToHead: this.eyeToHead[eye],
      head: this.head ? { valid: true, mat: this.head } : { valid: false, mat: IDENTITY },
    };
  }
}

// 假的把手：记下期望状态、上传的图像和指令；快照和事件由 FakeVr 发
export class FakeHandle implements XrHandle {
  session: XrSession = 'off';
  frame: XrFrame | null = null;
  layers: readonly XrLayer[] = [];
  readonly layerWrites: (readonly XrLayer[])[] = [];
  sets: readonly XrActionSet[] = [];
  readonly setWrites: (readonly XrActionSet[])[] = [];
  readonly images = new Map<string, Bitmap>();
  readonly imageWrites: string[] = [];
  released = false;
  private readonly frameFns = new Set<(frame: XrFrame) => void>();
  private readonly eventFns = new Set<(event: XrEvent) => void>();
  private readonly eyes: FakeEyes;

  constructor(eyes: FakeEyes) {
    this.eyes = eyes;
  }

  onFrame(fn: (frame: XrFrame) => void): () => void {
    this.frameFns.add(fn);
    return () => { this.frameFns.delete(fn); };
  }

  onEvent(fn: (event: XrEvent) => void): () => void {
    this.eventFns.add(fn);
    return () => { this.eventFns.delete(fn); };
  }

  setLayers(layers: readonly XrLayer[]): void {
    this.layers = structuredClone(layers);
    this.layerWrites.push(this.layers);
  }

  setActionSets(sets: readonly XrActionSet[]): void {
    this.sets = structuredClone(sets);
    this.setWrites.push(this.sets);
  }

  image(name: string, width: number, height: number, rgba: Uint8Array): void {
    this.images.set(name, { width, height, rgba });
    this.imageWrites.push(name);
  }

  pulse(): void {}
  bindings(): void {}
  preview(): void {}
  revert(): void {}
  hit(): Promise<XrHit | null> { return Promise.resolve(null); }
  room(): Promise<XrRoom | null> { return Promise.resolve(null); }
  commit(): Promise<boolean> { return Promise.resolve(false); }

  eye(eye: XrEye, box: XrBox, space: string): Promise<XrEyeImage | null> {
    assert.equal(space, 'standing');
    return this.released ? Promise.resolve(null) : this.eyes.read(eye, box);
  }

  release(): void {
    this.released = true;
    this.frameFns.clear();
    this.eventFns.clear();
  }

  // 运行时写来一帧
  emit(frame: XrFrame): void {
    this.frame = frame;
    this.session = frame.session;
    for (const fn of [...this.frameFns]) fn(frame);
  }

  // 运行时发来一个事件
  tell(event: XrEvent): void {
    if (event.kind === 'disconnected') this.session = 'off';
    for (const fn of [...this.eventFns]) fn(event);
  }

  // 键为 key 的悬浮层
  layer(key: string): XrLayer | undefined {
    return this.layers.find(l => l.key === key);
  }
}

const UNBOUND: XrActionValue = { bound: false, down: false, changed: false, x: 0, y: 0, origin: 0 };
const NO_POSE = { valid: false, mat: IDENTITY };

// 假的 VR 运行时(ctx.xr)：头显和手柄的姿态、按键，每次 frame 给取用了的把手写一帧快照
export class FakeVr implements XrService {
  readonly handles: FakeHandle[] = [];
  readonly options: XrOptions[] = [];
  readonly eyes = new FakeEyes();
  tracking = true;                                    // 连着 SteamVR
  readonly poses: Record<XrDevice, Mat34 | null> = { head: HEAD, left: LEFT, right: RIGHT };
  readonly repaints = new Map<string, number>();   // 悬浮层的键 → 运行时报出的重画请求的编号
  private readonly buttons = new Map<string, boolean>();         // 「动作 手」→ 按下
  private readonly before = new Map<string, boolean>();          // 上一帧的按下
  private readonly analog = new Map<string, number>();           // 「动作 手」→ 一维模拟动作的值；没有的表示没绑定
  private readonly sticks = new Map<string, { x: number; y: number }>();
  private readonly origins = new Map<string, number>();          // 「动作 手」→ 按键的标识；没有的是 GRIP
  private seq = 0;

  acquire(options?: XrOptions): XrHandle {
    this.handles.at(-1)?.release();
    const handle = new FakeHandle(this.eyes);
    this.handles.push(handle);
    this.options.push(options ?? {});
    return handle;
  }

  // 最近一次取用的把手
  get handle(): FakeHandle {
    return this.handles.at(-1) ?? assert.fail('没有取用');
  }

  // 取景的动作集挡住游戏
  get blocked(): boolean {
    return this.handle.sets.find(s => s.name === ACTION_SET)?.block === true;
  }

  // 键为 key 的悬浮层
  layer(key: string): XrLayer {
    return this.handle.layer(key) ?? assert.fail(`没有悬浮层 ${key}`);
  }

  press(action: string, hand: XrHand, down: boolean): void {
    this.buttons.set(`${action} ${hand}`, down);
  }

  // 一维模拟动作的值，null = 这只手上没有绑着它的按键
  pull(action: string, hand: XrHand, value: number | null): void {
    if (value === null) this.analog.delete(`${action} ${hand}`);
    else this.analog.set(`${action} ${hand}`, value);
  }

  tilt(action: string, hand: XrHand, v: { x: number; y: number }): void {
    this.sticks.set(`${action} ${hand}`, v);
  }

  // 动作绑定的按键的标识；0 = 不知道
  bind(action: string, hand: XrHand, origin: number): void {
    this.origins.set(`${action} ${hand}`, origin);
  }

  // 写一帧快照(没连着时写 off 的)
  frame(): void {
    const handle = this.handles.at(-1);
    if (!handle || handle.released) return;
    this.seq++;
    const pose = (d: XrDevice) => {
      const m = this.poses[d];
      return m ? { valid: true, mat: m } : NO_POSE;
    };
    const actions: Record<string, Record<XrHand, XrActionValue>> = {};
    const keys = new Set([...this.buttons.keys(), ...this.analog.keys(), ...this.sticks.keys(), ...this.origins.keys()].map(k => k.split(' ')[0] ?? ''));
    for (const action of keys) {
      const value = (hand: XrHand): XrActionValue => {
        const k = `${action} ${hand}`;
        const down = this.buttons.get(k) ?? false;
        const x = this.analog.get(k);
        const stick = this.sticks.get(k);
        if (this.buttons.has(k)) return { ...UNBOUND, bound: true, down, changed: down !== (this.before.get(k) ?? false), origin: this.origins.get(k) ?? GRIP };
        if (x !== undefined) return { ...UNBOUND, bound: true, x, origin: this.origins.get(k) ?? GRIP };
        if (stick) return { ...UNBOUND, bound: true, ...stick, origin: GRIP };
        return UNBOUND;
      };
      actions[action] = { left: value('left'), right: value('right') };
    }
    for (const [k, v] of this.buttons) this.before.set(k, v);
    const layers: Record<string, XrLayerState> = {};
    for (const l of handle.layers) {
      const image = 'image' in l.source ? handle.images.get(l.source.image) : undefined;
      layers[l.key] = { width: image?.width ?? 0, height: image?.height ?? 0, span: l.meters, shown: l.shown && l.place !== null, repaint: this.repaints.get(l.key) ?? 0 };
    }
    this.eyes.head = this.poses.head;
    handle.emit({
      seq: this.seq, time: performance.now(), hz: 100, session: this.tracking ? 'tracking' : 'off', headset: '', dashboard: false,
      poses: { standing: { head: pose('head'), left: pose('left'), right: pose('right') } },
      controllers: { left: null, right: null },
      actions,
      layers,
    });
  }

  // SteamVR 断开：事件和一份 off 的快照
  disconnect(): void {
    this.tracking = false;
    this.handles.at(-1)?.tell({ kind: 'disconnected' });
    this.frame();
  }
}

// 假的 ctx.xr 上接好的会话；手势的事件、每帧的通知、连上和断开都记下来。时钟手动走
export class Rig {
  readonly xr = new FakeVr();
  readonly logs: string[] = [];             // 日志，带级别的写成 'error: …'
  readonly events: GestureEvent[] = [];     // 手势的事件，按次序
  readonly trail: string[] = [];            // 'detach' 和各个手势事件的种类，按次序
  ticks = 0;                                // 每帧通知的次数
  pulls = 0;                                // 没在取景时按扳机的次数
  moves = 0;                                // 推动摇杆的帧数
  changed = 0;                              // 连接状态变化的通知次数
  blockInput = true;
  onTick: () => void = () => {};            // 每帧通知时多做的事
  framing: Framing = readSettings({}, 'zh-Hans').framing;   // 取景的设置
  readonly session: Session;
  private readonly clock: { now: number };

  constructor(t: TestContext) {
    this.clock = fakeClock(t);
    this.session = new Session({
      xr: this.xr,
      log: (text, level) => { this.logs.push(level ? `${level}: ${text}` : text); },
      blockInput: () => this.blockInput,
      framing: () => this.framing,
      changed: () => { this.changed++; },
      detach: () => { this.trail.push('detach'); },
      gesture: event => {
        this.events.push(event);
        this.trail.push(event.kind);
      },
      moving: () => { this.moves++; },
      pull: () => { this.pulls++; },
      tick: () => {
        this.ticks++;
        this.onTick();
      },
    });
  }

  get handle(): FakeHandle {
    return this.xr.handle;
  }

  // 时钟走 ms 毫秒，之后来一帧
  wait(ms: number): void {
    this.clock.now += ms;
    this.xr.frame();
  }

  // 走 n 帧
  step(n = 1): void {
    for (let i = 0; i < n; i++) this.wait(TICK);
  }

  // 握把、扳机按下或松开；下一帧起生效
  grip(side: Side, down: boolean): void {
    this.xr.press(ACTION_FRAME, side, down);
  }

  // 手柄报的握把力度，null = 不报；下一帧起生效
  squeeze(side: Side, force: number | null): void {
    this.xr.pull(ACTION_SQUEEZE, side, force);
  }

  // 取景键绑定的按键，0 表示不知道；未指定时与力度来自同一按键(握把)
  bindFrame(side: Side, key: number): void {
    this.xr.bind(ACTION_FRAME, side, key);
  }

  trigger(side: Side, down: boolean): void {
    this.xr.press(ACTION_SHOOT, side, down);
  }

  // 四个角标的悬浮层，按左上、右上、右下、左下
  corners(): XrLayer[] {
    return [0, 1, 2, 3].map(i => this.xr.layer(`corner.${i}`));
  }

  // 两只握把按住到取景框出现
  frame(): void {
    this.grip('left', true);
    this.grip('right', true);
    this.step(26);
    assert.equal(this.events.at(-1)?.kind, 'show');
  }
}

// 取用了并连上的一套
export function connected(t: TestContext): Rig {
  const rig = new Rig(t);
  rig.session.start();
  rig.step();
  assert.equal(rig.session.connected, true);
  return rig;
}

// 眼睛就在头显的位置、上下左右各 45° 的视锥，图像 200 × 200
export const VIEW: EyeView = { head: HEAD, pose: HEAD, frustum: { left: -1, right: 1, top: -1, bottom: 1 }, width: 200, height: 200 };

// 假的译文页：记录各次调用，页面的状态由测试改
export class FakeFeed implements CanvasFeed {
  private static asked = 0;                      // 最近一次重画请求的编号，各页共用
  readonly id = `${APP}/canvas.js`;
  readonly width = 0;
  readonly height = 0;
  state: PanelPageState = 'ready';
  readonly painting: boolean[] = [];             // 各次 setPainting 给的值
  readonly sizes: [number, number][] = [];       // 各次 resize 给的宽高
  readonly requests: number[] = [];              // 各次重画请求的编号
  framed = false;                                // 登记过帧回调
  closed = false;
  private told: (state: PanelPageState, detail?: string) => void = () => {};

  onFrame(): void { this.framed = true; }
  onDrop(): void {}
  onSize(): void {}
  onState(fn: (state: PanelPageState, detail?: string) => void): void { this.told = fn; }
  release(): void {}
  input(): void {}
  setPainting(on: boolean): void { this.painting.push(on); }
  setFrameRate(): void {}
  close(): void { this.closed = true; }
  resize(width: number, height: number): void { this.sizes.push([width, height]); }
  repaint(): number {
    const request = ++FakeFeed.asked;
    this.requests.push(request);
    return request;
  }

  // 页面的状态变了
  tell(state: PanelPageState, detail?: string): void {
    this.state = state;
    this.told(state, detail);
  }
}
