// 截图翻译组件测试的公共部分：姿态、手动推进的时钟、已接入的会话(假的 SteamVR 和显卡)及假的译文页。

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { CanvasFeed, PanelFrame, PanelPageState } from '@konkon-lab/foxpanel-sdk';
import type { SnapLink } from '../components/screen-translate/src/api.ts';
import type { FakeOverlay } from '../components/_shared/openvr/fake.ts';
import { FakeSnapBackend, type FakeSnapGpu, type FakeSnapVr } from '../components/screen-translate/src/fake.ts';
import { frameRect, type EyeView, type Rect } from '../components/screen-translate/src/frame.ts';
import type { GestureEvent } from '../components/screen-translate/src/gesture.ts';
import { ACTION_FRAME, ACTION_SHOOT, ACTION_SQUEEZE, Session } from '../components/screen-translate/src/session.ts';
import { readSettings, type Framing } from '../components/screen-translate/src/settings.ts';
import type { Mat34 } from '../components/_shared/openvr/mat.ts';
import { ROLE_LEFT, ROLE_RIGHT } from '../components/_shared/openvr/structs.ts';

export type Side = 'left' | 'right';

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

export const APP = 'yanuo.screen-translate';   // SteamVR 里的应用键
export const SOURCE = { left: '/user/hand/left', right: '/user/hand/right' } as const;
export const DEVICE = { left: 1, right: 2 } as const;   // 两只手的设备序号
export const ROLE = { left: ROLE_LEFT, right: ROLE_RIGHT } as const;
export const TICK = 10;                        // 刷新率 100 Hz 时一帧的毫秒数
export const PROBE = 5000;                     // 探测的间隔(ms)
export const BLOCK = 0x01ffffff;               // 屏蔽手柄按键时的输入优先级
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

// 一套假的 SteamVR 和显卡，上面接好会话；手势的事件、每帧的通知、连上和断开都记下来
export class SnapRig {
  readonly backend = new FakeSnapBackend();
  readonly logs: string[] = [];             // 日志，带级别的写成 'error: …'
  readonly events: GestureEvent[] = [];     // 手势的事件，按次序
  readonly trail: string[] = [];            // 'attach'、'detach' 和各个手势事件的种类，按次序
  readonly attached: SnapLink[] = [];       // 各次连上时交出来的连接
  ticks = 0;                                // 每帧通知的次数
  pulls = 0;                                // 没在取景时按扳机的次数
  moves = 0;                                // 推动摇杆的帧数
  changed = 0;                              // 连接状态变化的通知次数
  blockInput = true;
  onTick: () => void = () => {};            // 每帧通知时多做的事
  framing: Framing = readSettings({}, 'zh-Hans').framing;   // 取景的设置
  readonly session: Session;
  private readonly clock: { now: number };
  private readonly t: TestContext;

  constructor(t: TestContext) {
    this.t = t;
    this.clock = fakeClock(t);
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    this.backend.hz = 100;
    this.backend.prepare = vr => {
      vr.setPose(0, HEAD);
      vr.setRole(ROLE.left, DEVICE.left);
      vr.setRole(ROLE.right, DEVICE.right);
      vr.setPose(DEVICE.left, LEFT);
      vr.setPose(DEVICE.right, RIGHT);
    };
    this.session = new Session({
      log: (text, level) => { this.logs.push(level ? `${level}: ${text}` : text); },
      appKey: APP,
      appManifest: 'vr/manifest.vrmanifest',
      actionManifest: 'vr/actions.json',
      blockInput: () => this.blockInput,
      framing: () => this.framing,
      changed: () => { this.changed++; },
      attach: link => {
        this.attached.push(link);
        this.trail.push('attach');
      },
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
    }, this.backend);
  }

  get vr(): FakeSnapVr {
    const link = this.backend.links.at(-1);
    assert.ok(link);
    return link.vr;
  }

  get gpu(): FakeSnapGpu {
    const link = this.backend.links.at(-1);
    assert.ok(link);
    return link.gpu;
  }

  // 时钟和定时器一起走 ms 毫秒
  wait(ms: number): void {
    this.clock.now += ms;
    this.t.mock.timers.tick(ms);
  }

  // 走 n 帧
  step(n = 1): void {
    for (let i = 0; i < n; i++) this.wait(TICK);
  }

  // 握把、扳机按下或松开；下一帧起生效
  grip(side: Side, down: boolean): void {
    this.vr.press(ACTION_FRAME, SOURCE[side], down);
  }

  // 手柄报的握把力度，null = 不报；下一帧起生效
  squeeze(side: Side, force: number | null): void {
    this.vr.pull(ACTION_SQUEEZE, SOURCE[side], force);
  }

  // 取景键绑定的按键，null 表示未知；未指定时与力度来自同一按键(握把)
  bindFrame(side: Side, key: number | null): void {
    this.vr.bind(ACTION_FRAME, SOURCE[side], key);
  }

  trigger(side: Side, down: boolean): void {
    this.vr.press(ACTION_SHOOT, SOURCE[side], down);
  }

  // 四个角标的悬浮窗口，按左上、右上、右下、左下
  corners(): FakeOverlay[] {
    return [0, 1, 2, 3].map(i => {
      const o = this.vr.find(`${APP}:corner.${i}`);
      assert.ok(o);
      return o;
    });
  }

  // 两只握把按住到取景框出现
  frame(): void {
    this.grip('left', true);
    this.grip('right', true);
    this.step(26);
    assert.equal(this.events.at(-1)?.kind, 'show');
  }
}

// 连上的一套
export function connected(t: TestContext): SnapRig {
  const rig = new SnapRig(t);
  rig.session.start();
  assert.equal(rig.session.connected, true);
  return rig;
}

// 眼睛就在头显的位置、上下左右各 45° 的视锥，图像 200 × 200
export const VIEW: EyeView = { head: HEAD, pose: HEAD, frustum: { left: -1, right: 1, top: -1, bottom: 1 }, width: 200, height: 200 };

// 等待队列中的 promise 回调全部执行完毕
export const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 假的译文页：记录各次调用，帧和宿主释放帧的通知由测试发送
export class FakeFeed implements CanvasFeed {
  readonly id = `${APP}/canvas.js`;
  readonly width = 0;
  readonly height = 0;
  state: PanelPageState = 'ready';
  readonly painting: boolean[] = [];             // 各次 setPainting 给的值
  readonly sizes: [number, number][] = [];       // 各次 resize 给的宽高
  readonly released: number[] = [];              // 已归还各帧的序号
  closed = false;
  private frame: (f: PanelFrame) => void = () => {};
  private drop: (seq: number) => void = () => {};
  private told: (state: PanelPageState, detail?: string) => void = () => {};

  onFrame(fn: (f: PanelFrame) => void): void { this.frame = fn; }
  onDrop(fn: (seq: number) => void): void { this.drop = fn; }
  onSize(): void {}
  onState(fn: (state: PanelPageState, detail?: string) => void): void { this.told = fn; }
  release(seq: number): void { this.released.push(seq); }
  input(): void {}
  setPainting(on: boolean): void { this.painting.push(on); }
  setFrameRate(): void {}
  close(): void { this.closed = true; }
  resize(width: number, height: number): void { this.sizes.push([width, height]); }

  // 页面提交一帧：序号 seq，共享纹理的句柄为 BigInt(seq)
  push(seq: number, width: number, height: number): void {
    this.frame({ seq, handle: BigInt(seq), width, height });
  }

  // 宿主释放了一帧
  dropped(seq: number): void {
    this.drop(seq);
  }

  // 页面的状态变了
  tell(state: PanelPageState, detail?: string): void {
    this.state = state;
    this.told(state, detail);
  }
}
