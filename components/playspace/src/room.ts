// 一次连接中的游玩空间：起点和当前原点，手柄拖动、高度切换、还原，将结果交给 SteamVR 预览，断开时还原或写入配置。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import { mul, position, type Mat34 } from '../../_shared/openvr/mat.ts';
import type { SpaceVr } from './api.ts';
import { drag, NO_GRIPS, rise, type Grip, type Grips } from './gesture.ts';
import { canSave, inReach, sameOrigin, sameStart, SAVE_REACH, wallsAt, type Start } from './space.ts';

export const NO_ORIGIN = 'cannot read the play space origin';

export interface RoomOptions {
  height: number;     // 高度切换的升高量(米)
}

export interface RoomDeps {
  log(text: string, level?: LogLevel): void;
}

export interface FrameHand {
  index: number;        // 设备序号
  mat: Mat34 | null;    // 在原始空间里的姿态；没有时为 null
  held: boolean;        // 拖动键处于按下状态
}

// 一帧里读到的姿态和按键
export interface Frame {
  universe: bigint;          // 头显的追踪空间编号，0 = 没有
  configured: boolean;       // SteamVR 通知空间配置可能已变化(重新居中、重做房间设置)
  left: FrameHand;
  right: FrameHand;
  heightPressed: boolean;    // 这一帧按下的
  resetPressed: boolean;
}

// 仅在连接期间存在的状态
interface Link {
  vr: SpaceVr;
  universe: bigint;
  start: Start;
  now: Mat34;                    // 当前原点
  raised: boolean;               // 高度切换已启用
  atLimit: boolean;              // 上一次移动超出上限
  grips: Grips;                  // 上一帧按下拖动键的手
}

// 工作副本恢复成生效的配置，读出起点；读不到原点时为 null
function readStart(vr: SpaceVr): Start | null {
  vr.revert();
  const origin = vr.standing();
  return origin && { origin, bounds: vr.bounds() };
}

// 读出的配置 found 与起点相同，或仍是本组件预览中的原点和边界
const unchanged = ({ start, now }: Link, found: Start): boolean => sameStart(found, start) || sameStart(found, { origin: now, bounds: wallsAt(start, now) });

const gripOf =(h: FrameHand): Grip | null => (h.held && h.mat ? { index: h.index, at: position(h.mat) } : null);

export class Room {
  private readonly deps: RoomDeps;
  private readonly options: RoomOptions;
  private link: Link | null = null;

  constructor(deps: RoomDeps, options: RoomOptions) {
    this.deps = deps;
    this.options = options;
  }

  // 建立连接：读取起点；无法读取原点时不接管，返回 false
  attach(vr: SpaceVr, universe: bigint): boolean {
    const start = readStart(vr);
    if (!start) return false;
    this.link = { vr, universe, start, now: start.origin, raised: false, atLimit: false, grips: NO_GRIPS };
    return true;
  }

  // 断开前的清理：已移动且 keep 为真时将当前原点写入配置，否则撤销；两种情况均关闭预览。
  // 连接期间配置已被其他程序或房间设置更改时不写入，避免覆盖
  detach(keep: boolean): void {
    const { link } = this;
    if (!link) return;
    this.drop();
    const { vr, start, now } = link;
    try {
      if (keep && !sameOrigin(start.origin, now)) {
        const refused = this.save(link);
        if (refused === null) return;
        this.deps.log(refused, 'warn');
      }
      vr.revert();
    } finally {
      vr.hidePreview();
    }
  }

  // 将当前原点写入配置；未写入时返回原因
  private save(link: Link): string | null {
    if (!canSave(link.now)) return `play space offset is beyond ${SAVE_REACH} m, not saved`;
    const found = readStart(link.vr);
    if (!found || !unchanged(link, found)) return 'play space configuration changed, offset not saved';
    this.load(link);
    return link.vr.commit() ? null : 'play space offset could not be saved';
  }

  // SteamVR 已退出：舍弃本次连接，不再调用其接口
  drop(): void {
    this.link = null;
  }

  // 单帧处理。追踪空间变更且无法读取新起点时舍弃本次连接并抛出异常
  frame(f: Frame): void {
    const { link } = this;
    if (!link) return;
    this.follow(link, f.universe);
    if (f.configured) this.recheck(link);
    if (f.resetPressed) this.reset(link);
    if (f.heightPressed && this.move(link, rise(link.raised ? -this.options.height : this.options.height))) link.raised = !link.raised;
    const grips: Grips = { left: gripOf(f.left), right: gripOf(f.right) };
    this.move(link, drag(link.grips, grips));
    link.grips = grips;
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

  // 将当前原点和换算后的安全边界写入工作副本；起点无边界时保留工作副本中的边界
  private load({ vr, start, now }: Link): void {
    vr.setStanding(now);
    if (start.bounds.length > 0) vr.setBounds(wallsAt(start, now));
  }

  // 已移动时预览当前原点；未移动时撤销工作副本并关闭预览
  private show(link: Link): void {
    if (sameOrigin(link.start.origin, link.now)) {
      link.vr.revert();
      link.vr.hidePreview();
    } else {
      this.load(link);
      link.vr.showPreview();
    }
  }

  // 头显的追踪空间变为另一个非 0 值时，舍弃已有移动并重新读取起点
  private follow(link: Link, universe: bigint): void {
    if (universe === 0n || universe === link.universe) return;
    const first = link.universe === 0n;
    link.universe = universe;
    if (first) return;
    link.vr.hidePreview();
    this.deps.log(`tracking universe changed to ${universe}, play space offset dropped`, 'warn');
    this.restart(link, readStart(link.vr));
  }

  // 重新读取空间配置：未变化时恢复预览，已变化时舍弃已有移动，以新配置为起点
  private recheck(link: Link): void {
    const found = readStart(link.vr);
    if (found && unchanged(link, found)) {
      if (!sameOrigin(link.start.origin, link.now)) this.show(link);
      return;
    }
    link.vr.hidePreview();
    this.deps.log('play space configuration changed, offset dropped', 'warn');
    this.restart(link, found);
  }

  // 以 start 为起点重新开始；无法读取起点(null)时舍弃本次连接并抛出异常
  private restart(link: Link, start: Start | null): void {
    if (!start) {
      this.drop();
      throw new Error(NO_ORIGIN);
    }
    link.start = start;
    link.now = start.origin;
    link.raised = false;
    link.atLimit = false;
    link.grips = NO_GRIPS;
  }
}
