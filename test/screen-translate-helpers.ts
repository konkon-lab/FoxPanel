// 截图翻译组件测试的公共部分：姿态、手动推进的时钟、已接入的会话(假的 SteamVR 和显卡)。

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { SnapLink } from '../components/screen-translate/src/api.ts';
import { FakeSnapBackend, type FakeSnapGpu, type FakeSnapVr } from '../components/screen-translate/src/fake.ts';
import { frameRect, type EyeView, type Rect } from '../components/screen-translate/src/frame.ts';
import { Session } from '../components/screen-translate/src/session.ts';
import type { Mat34 } from '../components/_shared/openvr/mat.ts';
import { ROLE_LEFT, ROLE_RIGHT } from '../components/_shared/openvr/structs.ts';

export const near = (a: readonly number[], b: readonly number[], eps = 1e-9): void => {
  assert.equal(a.length, b.length);
  a.forEach((v, i) => assert.ok(Math.abs(v - (b[i] ?? NaN)) < eps, `[${a.join(', ')}] ≠ [${b.join(', ')}]`));
};

// 不带旋转、放在 (x, y, z) 的姿态(朝 -Z 看)
export const at = (x: number, y: number, z: number): Mat34 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];

// performance.now 换成手动走的时钟(ms)
export function fakeClock(t: TestContext): { now: number } {
  const clock = { now: 1000 };
  t.mock.method(performance, 'now', () => clock.now);
  return clock;
}

export const APP = 'yanuo.screen-translate';   // SteamVR 里的应用键
export const DEVICE = { left: 1, right: 2 } as const;   // 两只手的设备序号
export const ROLE = { left: ROLE_LEFT, right: ROLE_RIGHT } as const;
export const TICK = 10;                        // 刷新率 100 Hz 时一帧的毫秒数
export const PROBE = 5000;                     // 探测的间隔(ms)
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

// 一套假的 SteamVR 和显卡，上面接好会话；每帧的通知、连上和断开都记下来
export class SnapRig {
  readonly backend = new FakeSnapBackend();
  readonly logs: string[] = [];             // 日志，带级别的写成 'error: …'
  readonly trail: string[] = [];            // 'attach'、'detach'，按次序
  readonly attached: SnapLink[] = [];       // 各次连上时交出来的连接
  ticks = 0;                                // 每帧通知的次数
  changed = 0;                              // 连接状态变化的通知次数
  onTick: () => void = () => {};            // 每帧通知时多做的事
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
      changed: () => { this.changed++; },
      attach: link => {
        this.attached.push(link);
        this.trail.push('attach');
      },
      detach: () => { this.trail.push('detach'); },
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
