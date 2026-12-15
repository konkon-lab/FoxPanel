// 一次连接中的游玩空间：起点和当前原点，高度切换、还原，将结果交给 SteamVR 预览，断开时还原或写入配置。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import { mul, type Mat34 } from '../../_shared/openvr/mat.ts';
import type { SpaceVr } from './api.ts';
import { rise } from './gesture.ts';
import { canSave, sameOrigin, SAVE_REACH, wallsAt, type Start } from './space.ts';

export interface RoomOptions {
  height: number;     // 高度切换的升高量(米)
}

export interface RoomDeps {
  log(text: string, level?: LogLevel): void;
}

// 一帧里读到的按键
export interface Frame {
  heightPressed: boolean;    // 这一帧按下的
  resetPressed: boolean;
}

// 仅在连接期间存在的状态
interface Link {
  vr: SpaceVr;
  start: Start;
  now: Mat34;                    // 当前原点
  raised: boolean;               // 高度切换已启用
}

// 工作副本恢复成生效的配置，读出起点；读不到原点时为 null
function readStart(vr: SpaceVr): Start | null {
  vr.revert();
  const origin = vr.standing();
  return origin && { origin, bounds: vr.bounds() };
}

export class Room {
  private readonly deps: RoomDeps;
  private readonly options: RoomOptions;
  private link: Link | null = null;

  constructor(deps: RoomDeps, options: RoomOptions) {
    this.deps = deps;
    this.options = options;
  }

  // 建立连接：读取起点；无法读取原点时不接管，返回 false
  attach(vr: SpaceVr): boolean {
    const start = readStart(vr);
    if (!start) return false;
    this.link = { vr, start, now: start.origin, raised: false };
    return true;
  }

  // 断开前的清理：已移动且 keep 为真时将当前原点写入配置，否则撤销；两种情况均关闭预览
  detach(keep: boolean): void {
    const { link } = this;
    if (!link) return;
    this.drop();
    const { vr, start, now } = link;
    try {
      if (keep && !sameOrigin(start.origin, now)) {
        if (canSave(now)) {
          this.load(link);
          if (vr.commit()) return;
          this.deps.log('play space offset could not be saved', 'warn');
        } else {
          this.deps.log(`play space offset is beyond ${SAVE_REACH} m, not saved`, 'warn');
        }
      }
      vr.revert();
    } finally {
      vr.hidePreview();
    }
  }

  // SteamVR 已退出：舍弃本次连接，不再调用其接口
  drop(): void {
    this.link = null;
  }

  // 单帧处理
  frame(f: Frame): void {
    const { link } = this;
    if (!link) return;
    if (f.resetPressed) this.reset(link);
    if (f.heightPressed) {
      this.move(link, rise(link.raised ? -this.options.height : this.options.height));
      link.raised = !link.raised;
    }
  }

  // 原点恢复到起点，关闭高度切换
  private reset(link: Link): void {
    link.now = link.start.origin;
    link.raised = false;
    this.show(link);
  }

  // 按 motion 移动世界一次
  private move(link: Link, motion: Mat34): void {
    link.now = mul(motion, link.now);
    this.show(link);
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
}
