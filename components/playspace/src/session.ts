// 经 ctx.xr 用 SteamVR：激活本组件的动作集；连上时读起点，每帧把原始空间里两只手的姿态和按键交给 Room；
// 空间配置变化的事件到了时重新读配置，断开时舍弃这次连接；停下时还原或保留偏移(见 room.ts)。

import type { LogLevel, XrEvent, XrFrame, XrHand, XrHandle } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import type { Frame, FrameHand, Room } from './room.ts';
import { matOf } from './space.ts';

const RECHECK_MS = 1000;      // 两次重新读取空间配置的最短间隔(毫秒)：恢复预览本身也可能引起配置变化的通知
const RETRY_MS = 5000;        // 读不到原点时隔多久再读(毫秒)

export const ACTION_SET = '/actions/playspace';
export const ACTIONS = { drag: '/actions/playspace/in/Drag', height: '/actions/playspace/in/SwitchHeight', reset: '/actions/playspace/in/Reset' } as const;

export interface SessionDeps {
  log(text: string, level?: LogLevel): void;
  room: Room;
  keep(): boolean;             // 停下时保留偏移(设置 keepOnExit)
  now?(): number;              // 毫秒时钟；默认 performance.now
}

export class Session {
  private readonly deps: SessionDeps;
  private readonly xr: XrHandle;
  private readonly now: () => number;
  private offs: (() => void)[] = [];
  private live = false;                 // 连着 SteamVR
  private attaching = false;            // 正在读起点
  private retryAt = -Infinity;          // 读不到原点之后下一次读的时间(ms)
  private missing = false;              // 读不到原点已记过日志
  private was = { height: false, reset: false };   // 上一帧两个键是否按下(用于检测按下的时刻)
  private stale = false;                // 收到了空间配置变化的通知，尚未重新读取
  private universe = false;             // 收到了追踪空间换了的通知，尚未重新读取
  private checking = false;             // 正在重新读取
  private checkedAt = -Infinity;        // 最近一次重新读取空间配置的时间(ms)

  constructor(deps: SessionDeps, xr: XrHandle) {
    this.deps = deps;
    this.xr = xr;
    this.now = deps.now ?? (() => performance.now());
  }

  // 动作集以优先级 0 激活(按键照样交给游戏)，开始收帧和事件
  start(): void {
    this.xr.setActionSets([{ name: ACTION_SET, block: false }]);
    this.offs = [this.xr.onFrame(f => this.tick(f)), this.xr.onEvent(e => this.event(e))];
  }

  // 停下：不再收帧，按设置还原或保留偏移
  async stop(): Promise<void> {
    for (const off of this.offs) off();
    this.offs = [];
    this.live = false;
    try {
      await this.deps.room.detach(this.deps.keep());
    } catch (e) {
      this.deps.log(`cannot restore the play space: ${errorText(e)}`, 'error');
    }
  }

  private event(e: XrEvent): void {
    switch (e.kind) {
      case 'disconnected': return this.down();
      case 'universe': this.universe = true; return;
      case 'standingReset':
      case 'roomSetup':
      case 'overflow': this.stale = true; return;
      case 'connected': return;
    }
  }

  // 断开：舍弃这次连接(运行时还原预览)；下一次连接里读不到原点时重新记一次日志
  private down(): void {
    if (!this.live) return;
    this.live = false;
    this.missing = false;
    this.deps.room.drop();
    this.deps.log('steamvr disconnected');
  }

  private tick(frame: XrFrame): void {
    if (frame.session === 'off') return this.down();
    const now = this.now();
    if (!this.live) {
      this.live = true;
      this.stale = this.universe = false;
      this.retryAt = -Infinity;
      this.deps.log('steamvr connected');
    }
    const read = this.read(frame);
    if (!this.deps.room.attached) return this.attach(now);
    if (!this.checking && (this.universe || (this.stale && now - this.checkedAt >= RECHECK_MS))) this.recheck(now);
    this.deps.room.frame(read);
  }

  // 读起点；读不到原点时隔 RETRY_MS 再读，连续读不到只记一次
  private attach(now: number): void {
    if (this.attaching || now < this.retryAt) return;
    this.attaching = true;
    this.stale = this.universe = false;
    void this.deps.room.attach().then(got => {
      if (got === 'ok') this.missing = false;
      if (got !== 'missing') return;
      this.retryAt = this.now() + RETRY_MS;
      if (!this.missing) this.deps.log('cannot read the play space origin', 'warn');
      this.missing = true;
    }, (e: unknown) => {
      this.retryAt = this.now() + RETRY_MS;
      this.deps.log(`cannot read the play space: ${errorText(e)}`, 'error');
    }).finally(() => { this.attaching = false; });
  }

  // 重新读空间配置(同一时间只有一次)
  private recheck(now: number): void {
    const universe = this.universe;
    this.stale = this.universe = false;
    this.checkedAt = now;
    this.checking = true;
    void this.deps.room.recheck(universe).catch((e: unknown) => {
      this.deps.log(`cannot read the play space: ${errorText(e)}`, 'error');
    }).finally(() => { this.checking = false; });
  }

  // 这一帧原始空间里两只手的姿态和按键
  private read(frame: XrFrame): Frame {
    const raw = frame.poses.raw;
    const down = (action: string, hand: XrHand): boolean => frame.actions[action]?.[hand].down === true;
    const hand = (h: XrHand): FrameHand => {
      const c = frame.controllers[h];
      const pose = raw?.[h];
      return { index: c?.index ?? -1, mat: c && pose?.valid ? matOf(pose.mat) : null, held: c !== null && down(ACTIONS.drag, h) };
    };
    const height = down(ACTIONS.height, 'left') || down(ACTIONS.height, 'right');
    const reset = down(ACTIONS.reset, 'left') || down(ACTIONS.reset, 'right');
    const out: Frame = { left: hand('left'), right: hand('right'), heightPressed: height && !this.was.height, resetPressed: reset && !this.was.reset };
    this.was = { height, reset };
    return out;
  }
}
