// 与 SteamVR 的连接：未连接时每 PROBE_MS 检测一次，SteamVR 运行时建立连接；连接期间每帧读取事件、姿态和按键并交给 Room。
// SteamVR 退出或单帧出错时断开；停止或出错时还原或保留偏移(见 room.ts)。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import type { Handle, SpaceBackend, SpaceVr } from './api.ts';
import { NO_ORIGIN, type Frame, type FrameHand, type Room } from './room.ts';
import { EVENT_QUIT, EVENT_ROOM_SETUP, EVENT_STANDING_RESET, EVENT_UNIVERSE_CHANGED, MAX_DEVICES, NATIVE, ROLE_LEFT, ROLE_RIGHT } from './vr.ts';

const PROBE_MS = 5000;        // 未连接时检测 SteamVR 的间隔
const TICK_MS = 1000 / 90;    // 每帧循环的间隔(毫秒)
const RECHECK_MS = 1000;      // 两次重新读取空间配置的最短间隔(毫秒)：恢复预览本身也可能引起配置变化的通知
// 空间配置可能已变化的事件
const CONFIGURED: readonly number[] = [EVENT_UNIVERSE_CHANGED, EVENT_ROOM_SETUP, EVENT_STANDING_RESET];

export const ACTION_SET = '/actions/space';
export const ACTIONS = { drag: '/actions/space/in/Drag', height: '/actions/space/in/SwitchHeight', reset: '/actions/space/in/Reset' } as const;
const SOURCES = { left: '/user/hand/left', right: '/user/hand/right' } as const;

export interface SessionDeps {
  log(text: string, level?: LogLevel): void;
  room: Room;
  appManifest: string;
  appKey: string;
  actionManifest: string;
  keep(): boolean;             // 停止时保留偏移(设置 keepOnExit)
}

interface Input {
  set: Handle;
  drag: Handle;
  height: Handle;
  reset: Handle;
  left: Handle;
  right: Handle;
}

export class Session {
  private readonly deps: SessionDeps;
  private readonly backend: SpaceBackend;
  private vr: SpaceVr | null = null;
  private input: Input | null = null;
  private loop: NodeJS.Timeout | undefined;
  private probeTimer: NodeJS.Timeout | undefined;
  private failure = '';                 // 最近一次连接失败的错误文字，相同错误仅记录一次日志
  private was = { height: false, reset: false };   // 上一帧两个键是否按下(用于检测按下的时刻)
  private stale = false;                // 收到了空间配置变化的通知，尚未重新读取
  private checkedAt = -Infinity;        // 最近一次重新读取空间配置的时间(ms)

  constructor(deps: SessionDeps, backend: SpaceBackend = NATIVE) {
    this.deps = deps;
    this.backend = backend;
  }

  get connected(): boolean {
    return this.vr !== null;
  }

  start(): void {
    if (this.probeTimer) return;
    this.probe();
    this.probeTimer = setInterval(() => this.probe(), PROBE_MS);
  }

  // 停止探测；已连接时按设置还原或保留偏移后断开
  stop(): void {
    clearInterval(this.probeTimer);
    this.probeTimer = undefined;
    if (this.vr) this.end(true);
  }

  private probe(): void {
    if (this.vr) return;
    try {
      if (!this.backend.running()) {
        this.failure = '';
        return;
      }
      this.connect();
      this.failure = '';
    } catch (e) {
      const text = errorText(e);
      if (text !== this.failure) this.deps.log(`vr: ${text}`, 'error');
      this.failure = text;
    }
  }

  private connect(): void {
    const { log, appManifest, appKey, actionManifest, room } = this.deps;
    const vr = this.backend.connect({ appManifest, appKey, actionManifest, log });
    try {
      this.input = {
        set: vr.handle('set', ACTION_SET),
        drag: vr.handle('action', ACTIONS.drag),
        height: vr.handle('action', ACTIONS.height),
        reset: vr.handle('action', ACTIONS.reset),
        left: vr.handle('source', SOURCES.left),
        right: vr.handle('source', SOURCES.right),
      };
    } catch (e) {
      log(`vr: controller input unavailable: ${errorText(e)}`, 'warn');
      this.input = null;
    }
    try {
      if (!room.attach(vr, vr.universeId())) throw new Error(NO_ORIGIN);
    } catch (e) {
      this.input = null;
      vr.shutdown();
      throw e;
    }
    this.vr = vr;
    this.was = { height: false, reset: false };
    this.stale = false;
    this.loop = setInterval(() => this.tick(), TICK_MS);
    log('steamvr connected');
  }

  // 断开连接。tidy 为真时按设置还原或保留偏移(SteamVR 正在退出时不执行)
  private end(tidy: boolean): void {
    clearInterval(this.loop);
    this.loop = undefined;
    const vr = this.vr;
    this.vr = null;
    this.input = null;
    if (!vr) return;
    try {
      if (tidy) this.deps.room.detach(this.deps.keep());
      else this.deps.room.drop();
    } catch (e) {
      this.deps.log(`vr: cannot restore the play space: ${errorText(e)}`, 'error');
      this.deps.room.drop();
    }
    try { vr.shutdown(); } catch { /* 连接已经断了 */ }
    this.deps.log('steamvr disconnected');
  }

  private tick(): void {
    const vr = this.vr;
    if (!vr) return;
    try {
      const events = vr.events();
      if (events.includes(EVENT_QUIT)) return this.end(false);
      if (events.some(e => CONFIGURED.includes(e))) this.stale = true;
      const now = performance.now();
      const configured = this.stale && now - this.checkedAt >= RECHECK_MS;
      if (configured) {
        this.stale = false;
        this.checkedAt = now;
      }
      this.deps.room.frame(this.read(vr, configured));
    } catch (e) {
      this.deps.log(`vr: ${errorText(e)}`, 'error');
      this.end(true);
    }
  }

  // 这一帧的姿态和按键
  private read(vr: SpaceVr, configured: boolean): Frame {
    const pose = vr.poses();
    const { input } = this;
    if (input) vr.activate(input.set);
    const pressed = (action: Handle | undefined): boolean => !!input && action !== undefined && (vr.button(action, input.left) || vr.button(action, input.right));
    const hand = (role: number, source: Handle | undefined): FrameHand => {
      const index = vr.roleIndex(role);
      const real = index > 0 && index < MAX_DEVICES;
      const p = real ? pose(index) : null;
      return {
        index,
        mat: p?.valid ? p.mat : null,
        held: !!input && source !== undefined && vr.button(input.drag, source),
      };
    };
    const height = pressed(input?.height);
    const reset = pressed(input?.reset);
    const frame: Frame = {
      universe: vr.universeId(),
      configured,
      left: hand(ROLE_LEFT, input?.left),
      right: hand(ROLE_RIGHT, input?.right),
      heightPressed: height && !this.was.height,
      resetPressed: reset && !this.was.reset,
    };
    this.was = { height, reset };
    return frame;
  }
}
