// 一次连接中的游玩空间：起点和当前原点，手柄拖动、高度切换、还原；经 ctx.xr 的一次性指令预览、还原、写进配置。
// 指令按顺序执行，读配置和写配置的结果晚几帧到；结果到之前断开或重新开始了的，结果不用。

import type { LogLevel, XrHandle } from '@konkon-lab/foxpanel-sdk';
import { mul, position, type Mat34 } from '../../_shared/mat.ts';
import { drag, NO_GRIPS, rise, type Grip, type Grips } from './gesture.ts';
import { canSave, inReach, sameOrigin, sameStart, SAVE_REACH, startOf, type Start } from './space.ts';

// 用到的空间配置指令
export type Chaperone = Pick<XrHandle, 'room' | 'preview' | 'commit' | 'revert'>;

export interface RoomOptions {
  height: number;     // 高度切换的升高量(米)
}

export interface RoomDeps {
  log(text: string, level?: LogLevel): void;
  timer?(fn: () => void, ms: number): () => void;   // ms 毫秒后调 fn，返回取消函数；默认 setTimeout
}

const SAVE_MS = 3000;          // 停下时保存偏移(读配置、写配置合计)的时限(毫秒)，在宿主等清理的 5 秒以内
const LATE = Symbol('late');   // 时限到了还没有结果

// 一个时限：race(p) 在时限到之前给 p 的结果，到了时给 LATE；用完调 cancel
function deadline(ms: number, timer: NonNullable<RoomDeps['timer']>): { race<T>(p: Promise<T>): Promise<T | typeof LATE>; cancel(): void } {
  let cancel = (): void => undefined;
  const over = new Promise<typeof LATE>(resolve => { cancel = timer(() => resolve(LATE), ms); });
  return { race: p => Promise.race([p, over]), cancel: () => cancel() };
}

const defaultTimer = (fn: () => void, ms: number): (() => void) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};

export interface FrameHand {
  index: number;        // 设备序号；没有这只手柄时为 -1
  mat: Mat34 | null;    // 在原始空间里的姿态；没有或追踪不正常时为 null
  held: boolean;        // 拖动键处于按下状态
}

// 一帧里读到的姿态和按键
export interface Frame {
  left: FrameHand;
  right: FrameHand;
  heightPressed: boolean;    // 这一帧按下的
  resetPressed: boolean;
}

// 连上之后的结果：ok 读到了起点；missing 读不到原点；stale 结果到之前断开或重新连上了
export type Attach = 'ok' | 'missing' | 'stale';

// 读到起点之后的状态
interface Link {
  start: Start;
  now: Mat34;                    // 当前原点
  raised: boolean;               // 高度切换已启用
  atLimit: boolean;              // 上一次移动超出上限
  grips: Grips;                  // 上一帧按下拖动键的手
  hold: boolean;                 // 正在重新读配置(仅由 recheck 设置和撤销)：挪动照常记下，不发预览
}

const moved = (link: Link): boolean => !sameOrigin(link.start.origin, link.now);

// 读出的配置 found 与起点相同，或就是本组件预览中的原点和边界
const unchanged = ({ start, now }: Link, found: Start): boolean => sameStart(found, start) || sameStart(found, { origin: now, bounds: start.bounds });

const gripOf = (h: FrameHand): Grip | null => (h.held && h.mat ? { index: h.index, at: position(h.mat) } : null);

export class Room {
  private readonly deps: RoomDeps;
  private readonly options: RoomOptions;
  private readonly xr: Chaperone;
  private link: Link | null = null;
  private epoch = 0;             // 每次开始读起点、断开时加 1：之前发出的读取的结果作废

  constructor(deps: RoomDeps, options: RoomOptions, xr: Chaperone) {
    this.deps = deps;
    this.options = options;
    this.xr = xr;
  }

  // 读到了起点，在接管
  get attached(): boolean {
    return this.link !== null;
  }

  // 连上后读起点：工作副本恢复成生效的配置后读出
  async attach(): Promise<Attach> {
    const epoch = ++this.epoch;
    this.link = null;
    this.xr.revert();
    const start = startOf(await this.xr.room());
    if (epoch !== this.epoch) return 'stale';
    if (!start) return 'missing';
    this.link = { start, now: start.origin, raised: false, atLimit: false, grips: NO_GRIPS, hold: false };
    return 'ok';
  }

  // 断开了：舍弃这次连接(预览由运行时还原)，之前发出的读取的结果不用
  drop(): void {
    this.epoch++;
    this.link = null;
  }

  // 停下：挪过且 keep 为真时把当前原点写进配置，否则还原；连接期间配置已被别的程序或房间设置改过时不写，避免覆盖
  async detach(keep: boolean): Promise<void> {
    const { link } = this;
    this.drop();
    if (!link || !moved(link)) return;
    if (keep) {
      const refused = await this.save(link);
      if (refused === null) return;
      this.deps.log(refused, 'warn');
    }
    this.xr.revert();
  }

  // 把当前原点写进配置；没写时返回原因。读配置、核对、预览、写配置合计不超过 SAVE_MS；到时停止等待，还没发写配置的指令时就不发
  private async save(link: Link): Promise<string | null> {
    if (!canSave(link.now)) return `play space offset is beyond ${SAVE_REACH} m, not saved`;
    const limit = deadline(SAVE_MS, this.deps.timer ?? defaultTimer);
    try {
      const found = await limit.race(this.reread());
      if (found === LATE) return 'play space configuration was not read in time, offset not saved';
      if (!found || !unchanged(link, found)) return 'play space configuration changed, offset not saved';
      this.preview(link);
      const saved = await limit.race(this.xr.commit());
      if (saved === LATE) return 'play space offset was not saved in time';
      return saved ? null : 'play space offset could not be saved';
    } finally {
      limit.cancel();
    }
  }

  // 重新读生效的配置：工作副本还原后读出。结果到之前不显示预览，由调用方按结果决定恢复预览还是舍弃偏移
  private async reread(): Promise<Start | null> {
    this.xr.revert();
    return startOf(await this.xr.room());
  }

  // 单帧处理
  frame(f: Frame): void {
    const { link } = this;
    if (!link) return;
    if (f.resetPressed) this.reset(link);
    if (f.heightPressed && this.move(link, rise(link.raised ? -this.options.height : this.options.height))) link.raised = !link.raised;
    const grips: Grips = { left: gripOf(f.left), right: gripOf(f.right) };
    this.move(link, drag(link.grips, grips));
    link.grips = grips;
  }

  // 空间配置可能变了(重新居中、房间设置写入；universe 为真时是追踪空间换了)：工作副本还原后重新读配置，
  // 结果到之前预览收起(挪动照常记下)，不在可能已变的配置上显示旧的偏移。
  // 没变时偏移保持、恢复预览；变了或追踪空间换了时以新配置为起点，舍弃了偏移(含读取期间的挪动)时记警告；读不到原点时停止接管
  async recheck(universe: boolean): Promise<void> {
    const { link } = this;
    if (!link) return;
    const epoch = this.epoch;
    link.hold = true;
    let found: Start | null;
    try {
      found = await this.reread();
    } finally {
      link.hold = false;
    }
    if (epoch !== this.epoch) return;
    if (!universe && found && unchanged(link, found)) {
      if (moved(link)) this.preview(link);
      return;
    }
    if (moved(link)) this.deps.log(universe ? 'tracking universe changed, play space offset dropped' : 'play space configuration changed, offset dropped', 'warn');
    if (!found) return this.drop();
    link.start = found;
    link.now = found.origin;
    link.raised = false;
    link.atLimit = false;
    link.grips = NO_GRIPS;
  }

  // 原点恢复到起点，关闭高度切换
  private reset(link: Link): void {
    link.now = link.start.origin;
    link.raised = false;
    link.atLimit = false;
    this.show(link);
  }

  // 按 motion 移动世界一次，返回是否已移动；超出上限时不移动，连续超出仅记录一次日志
  private move(link: Link, motion: Mat34 | null): boolean {
    if (!motion) return false;
    const next = mul(motion, link.now);
    if (!inReach(next)) {
      if (!link.atLimit) this.deps.log('play space offset reached the limit', 'warn');
      link.atLimit = true;
      return false;
    }
    link.atLimit = false;
    link.now = next;
    this.show(link);
    return true;
  }

  // 挪动之后的显示：挪过时预览，没挪时还原并收起预览；正在重新读配置时不发
  private show(link: Link): void {
    if (link.hold) return;
    if (moved(link)) this.preview(link);
    else this.xr.revert();
  }

  // 预览当前原点；安全边界是起点的，留在真实房间里
  private preview(link: Link): void {
    this.xr.preview({ standing: link.now, bounds: link.start.bounds });
  }
}
