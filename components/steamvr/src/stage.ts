// 面板表：开过页面的面板各一条(页面的把手、悬浮窗口、出过的错)，生命周期长于 SteamVR 连接——断开时仅释放悬浮窗口和纹理，
// 页面保留并停止绘制，重新连接后为应显示的面板重建悬浮窗口。每帧按布局核对：建或销毁悬浮窗口(一帧最多一个)、显示和隐藏、宽度、位置；
// 执行交互算出的指令；逐块把纹理交给 SteamVR。单块面板出错仅影响其自身，显卡设备丢失时才向上抛出(由会话断开并重连)。
// 附着在头显或手上的面板：布局里记的是相对那个设备的变换(没摆过的用那个设备的默认位置，不记进布局)，
// 每帧结合设备姿态计算面板空间中的姿态(供求交、圆点使用)；被抓取移动期间以上一帧给定的面板空间姿态为准，设备移动时不随之移动；
// 设备不在、抬手才显示的面板未朝向眼睛时，悬浮窗口隐藏并待命(页面照常绘制)，该面板不计入本帧显示中的面板。

import type { LogLevel, PanelAnchor, PanelFeed, PanelInfo } from '@konkon-lab/foxpanel-sdk';
import {
  anchorOf, glances, grabDelayOf, isOpen, metersOf, movable, PAGE_LINGER_MS, place, recordOf, setOpen, setPanel, shownSet, type Pose,
} from '../../_shared/panels/layout.ts';
import { errorText } from '../../_shared/util.ts';
import type { Gpu, Vr } from './api.ts';
import { GpuLost } from '../../_shared/d3d/com.ts';
import type { Handle } from '../../_shared/openvr/base.ts';
import type { Board } from './control.ts';
import { anchorDefault, anchorPose, arrange, glanceShown, needsArrange, relativeTo } from './geometry.ts';
import { position, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import type { Command, PanelShape } from './interact.ts';
import { overlayKey, Surface } from './surface.ts';

const FAULT_WINDOW_MS = 10_000;   // 一块面板在这么长时间(毫秒)里
const FAULT_LIMIT = 3;            // 出错这么多次就停用
const FAULT_REST_MS = 1000;       // 面板出错后暂停该时长(毫秒)再重试：期间不打开其页面、不操作其悬浮窗口、不提交其纹理
const OVERLAYS_PER_FRAME = 1;     // 一帧里最多建或销毁这么多个悬浮窗口

// 交互指令中针对单块面板的指令
export type PanelCommand = Extract<Command, { id: string }>;

// 面板能附着的设备
type Mount = Exclude<PanelAnchor, 'world'>;

// 能附着的设备这一帧的情况：设备序号和它在面板空间里的姿态；设备不在、姿态无效时为 null
export type Mounts = Readonly<Record<Mount, { device: number; pose: Mat34 } | null>>;

// 一个设备都不在
const NO_MOUNTS: Mounts = { head: null, left: null, right: null };

// 清单里的页面宽度对应的纹理宽度(像素)：和宿主报页面尺寸时的算法一样
const fullWidthOf = (info: PanelInfo): number => Math.round(info.width * info.scale);

// 这一帧显示着的一块面板：交互用的形状，加求交用的悬浮窗口句柄和纹理像素
export interface StageShape extends PanelShape {
  handle: Handle;
  width: number;
  height: number;
}

export interface StageDeps {
  board: Board;
  open(id: string): PanelFeed;                    // 开一块面板的页面(离屏、交帧)
  log(text: string, level?: LogLevel): void;
  everyFrame: boolean;                            // 每个显示帧都向 SteamVR 提交纹理；为假时仅在画面变化或悬浮窗口刚显示时提交
  native: boolean;                                // 附着面板由 SteamVR 驱动随设备移动；为假时每帧将计算出的姿态设为绝对位置
}

interface Slot {
  id: string;
  feed: PanelFeed | null;          // 开着的页面
  painting: boolean;               // 页面在画
  surface: Surface | null;         // 悬浮窗口；未连接或尚未轮到创建时为 null
  visible: boolean;                // 悬浮窗口显示着
  hiddenAt: number;                // 从什么时候起不显示(ms)
  placed: Pose | null | undefined; // 已应用到悬浮窗口的布局位置；undefined = 该悬浮窗口尚未放置
  sized: number;                   // 布局里已经用到悬浮窗口上的宽度(米)
  anchor: PanelAnchor;             // 布局里已经用到悬浮窗口上的附着对象
  relative: Mat34 | null;          // 附着面板当前相对设备的变换(被抓取移动时与布局记录不同)；固定于空间的或尚未计算时为 null
  carried: Mat34 | null;           // 附着的面板被抓着挪：上一帧给它的面板空间里的姿态；没被抓着时为 null
  standby: boolean;                // 附着的面板该显示着：悬浮窗口待命，设备不在、没抬手时隐藏，页面照常画
  raised: boolean;                 // 抬手才显示最近一次算出的结果(设备不在、头显姿态无效的那几帧不动它)；不用抬手的面板为真
  away: boolean;                   // 该显示而这一刻没在显示(设备不在、没抬手)
  faults: number[];                // 最近几次出错的时间(ms)
  restUntil: number;               // 出错后暂停的截止时间(ms)
}

export class Stage {
  private readonly deps: StageDeps;
  private readonly slots = new Map<string, Slot>();
  private vr: Vr | null = null;
  private gpu: Gpu | null = null;
  private mounts: Mounts = NO_MOUNTS;   // 最近一帧各个设备的情况

  constructor(deps: StageDeps) {
    this.deps = deps;
  }

  // 已连接：此后每帧按布局创建悬浮窗口
  attach(vr: Vr, gpu: Gpu): void {
    this.vr = vr;
    this.gpu = gpu;
  }

  // 已断开：释放悬浮窗口和纹理，页面保留并停止绘制；清除抬手才显示的判断结果
  detach(): void {
    const now = performance.now();
    for (const slot of this.slots.values()) {
      slot.surface?.dispose();
      slot.surface = null;
      slot.placed = undefined;
      slot.relative = null;
      if (slot.visible || slot.standby) slot.hiddenAt = now;
      slot.visible = false;
      slot.standby = false;
      slot.raised = false;
      slot.away = false;
      this.paint(slot, false);
    }
    this.vr = null;
    this.gpu = null;
    this.mounts = NO_MOUNTS;
  }

  // 全部清理：释放悬浮窗口并关闭页面(本显示方不再生效，页面由生效的显示方打开)
  clear(): void {
    for (const slot of [...this.slots.values()]) this.retire(slot);
  }

  // 设置页面是否绘制；状态未变时不通知
  private paint(slot: Slot, on: boolean): void {
    if (!slot.feed || slot.painting === on) return;
    slot.painting = on;
    slot.feed.setPainting(on);
  }

  // 加一条：还没有页面和悬浮窗口
  private add(id: string, now: number): Slot {
    const slot: Slot = {
      id, feed: null, painting: false, surface: null, visible: false, hiddenAt: now, placed: undefined, sized: 0,
      anchor: 'world', relative: null, carried: null, standby: false, raised: false, away: false, faults: [], restUntil: 0,
    };
    this.slots.set(id, slot);
    return slot;
  }

  // 移除一条记录：释放悬浮窗口并关闭页面
  private retire(slot: Slot): void {
    this.slots.delete(slot.id);
    slot.surface?.dispose();
    slot.surface = null;
    slot.feed?.close();
    slot.feed = null;
  }

  // 面板出错一次：记录一行警告，暂停 FAULT_REST_MS 后重试；FAULT_WINDOW_MS 内达到 FAULT_LIMIT 次则停用——
  // 释放悬浮窗口、关闭页面，布局中视为关闭并附带原因。显卡设备丢失不计入该面板，原样向上抛出
  private fault(slot: Slot, e: unknown): void {
    if (e instanceof GpuLost) throw e;
    const reason = errorText(e);
    this.deps.log(`panel ${slot.id}: ${reason}`, 'warn');
    const now = performance.now();
    slot.faults = [...slot.faults.filter(t => now - t < FAULT_WINDOW_MS), now];
    slot.restUntil = now + FAULT_REST_MS;
    if (slot.faults.length < FAULT_LIMIT || this.slots.get(slot.id) !== slot) return;
    this.retire(slot);
    this.deps.board.fail(slot.id, reason);
  }

  // 打开该面板的页面：初始停止绘制，待悬浮窗口显示后再绘制。页面出错计为该面板的一次错误(关闭页面，暂停后重新打开)；
  // 页面失效(被其他显示方接管或面板已不在目录中)：解除页面，该面板视为关闭，悬浮窗口由每帧的核对按限额销毁
  private open(slot: Slot): void {
    const feed = this.deps.open(slot.id);
    slot.feed = feed;
    slot.painting = true;
    this.paint(slot, false);
    slot.surface?.attach(feed);
    feed.onState((state, detail) => {
      if (slot.feed !== feed || (state !== 'failed' && state !== 'gone')) return;
      slot.surface?.attach(null);
      slot.feed = null;
      feed.close();
      if (state === 'failed') this.fault(slot, detail ?? 'panel page failed');
      else this.deps.board.change(layout => setOpen(layout, this.deps.board.settings, slot.id, false));
    });
  }

  // 未连接时：移除页面已失效的面板，以及不显示达到 PAGE_LINGER_MS 且清单未声明 keep 的面板
  expire(): void {
    const now = performance.now();
    for (const slot of [...this.slots.values()]) {
      const keep = this.deps.board.list.find(p => p.id === slot.id)?.keep === true;
      if (!slot.visible && (!slot.feed || (!keep && now - slot.hiddenAt >= PAGE_LINGER_MS))) this.retire(slot);
    }
  }

  // 每帧按布局核对，返回本帧显示中的面板。head 为本帧获取的头显矩阵：尚未放置或显示时需移回面前的面板据此放置；
  // mounts 是能附着的设备这一帧的情况(抬手才显示按里面头显的姿态判断)
  reconcile(head: Mat34, mounts: Mounts): StageShape[] {
    const { vr, gpu } = this;
    if (!vr || !gpu) return [];
    this.mounts = mounts;
    const { board } = this.deps;
    const now = performance.now();
    const list = board.list;
    const shown = new Set(shownSet(board.layout, board.settings));
    let budget = OVERLAYS_PER_FRAME;
    // 本帧是否还能创建或销毁 slot 的悬浮窗口：无悬浮窗口时不计入限额
    const spend = (slot: Slot): boolean => {
      if (!slot.surface) return true;
      if (budget <= 0) return false;
      budget--;
      return true;
    };
    for (const slot of [...this.slots.values()]) {
      if (!list.some(p => p.id === slot.id) && spend(slot)) this.retire(slot);
    }
    const shapes: StageShape[] = [];
    for (const info of list) {
      let slot = this.slots.get(info.id);
      try {
        if (!shown.has(info.id)) {
          // 清单声明 keep 且处于打开状态的面板(被总开关收起或超出显示上限)：页面保持打开并停止绘制，显示时无需等待加载
          const warm = info.keep && isOpen(board.layout, info.id);
          if (!slot) {
            if (!warm) continue;
            slot = this.add(info.id, now);
          }
          if (slot.visible || slot.standby) {
            slot.surface?.setStandby(false);
            slot.surface?.setShown(false);
            if (slot.surface?.visible) continue;
            slot.visible = false;
            slot.standby = false;
            slot.raised = false;
            slot.away = false;
            slot.hiddenAt = now;
            this.paint(slot, false);
          } else if (warm) {
            if (!slot.feed && now >= slot.restUntil) this.open(slot);
          } else if ((!slot.feed || (!info.keep && now - slot.hiddenAt >= PAGE_LINGER_MS)) && spend(slot)) this.retire(slot);
          continue;
        }
        slot ??= this.add(info.id, now);
        const anchor = anchorOf(board.layout, info.id);
        if (anchor !== slot.anchor) {
          slot.anchor = anchor;
          slot.placed = undefined;
          slot.relative = null;
          slot.raised = false;
        }
        const riding = anchor === 'world' ? null : this.ride(slot, anchor);
        slot.away = anchor !== 'world' && !riding;
        if (now < slot.restUntil) continue;
        if (!slot.feed) this.open(slot);
        if (!slot.surface) {
          if (budget <= 0) continue;
          budget--;
          slot.sized = metersOf(board.layout, info);
          slot.surface = new Surface(vr, gpu, {
            key: overlayKey(info.id), name: `FoxPanel ${info.id}`, meters: slot.sized, fullWidth: fullWidthOf(info), everyFrame: this.deps.everyFrame,
          }, slot.feed, text => this.deps.log(`vr: ${info.id} ${text}`));
        }
        const shape = anchor === 'world' ? this.show(slot, slot.surface, info, head, list, shown) : this.showOn(slot, slot.surface, info, anchor, riding);
        if (shape) shapes.push(shape);
      } catch (e) {
        if (!slot) throw e;
        this.fault(slot, e);
      }
    }
    board.conceal([...this.slots.values()].filter(slot => slot.away && shown.has(slot.id)).map(slot => slot.id));
    return shapes;
  }

  // 附着面板本帧在面板空间中的姿态：设备姿态乘以相对变换。布局未记录相对变换时使用该设备的默认位置(不写入布局)；
  // 未显示时或布局记录变化时，相对变换以布局记录为准。被抓取移动时使用上一帧给定的姿态(设备移动时不随之移动，
  // 相对变换由本帧的指令提供)。
  // 设备不在、抬手才显示的面板正面未朝向眼睛时为 null；头显姿态无效时抬手才显示沿用最近一次的判断结果
  private ride(slot: Slot, anchor: Mount): Mat34 | null {
    const { board } = this.deps;
    const recorded = recordOf(board.layout, slot.id)?.pose ?? null;
    if (!slot.relative || !slot.visible || recorded !== slot.placed) {
      slot.placed = recorded;
      slot.relative = recorded ?? anchorDefault(anchor);
      slot.carried = null;
    }
    const mount = this.mounts[anchor];
    const carried = slot.carried;
    slot.carried = null;
    if (!mount) return null;
    const world = carried ?? anchorPose(mount.pose, slot.relative);
    const eye = this.mounts.head?.pose;
    slot.raised = !glances(board.layout, slot.id) || (eye ? glanceShown(eye, world, slot.raised) : slot.raised);
    return slot.raised ? world : null;
  }

  // 一块面板这一帧的形状
  private shape(surface: Surface, info: PanelInfo, anchor: PanelAnchor): StageShape | null {
    const { board } = this.deps;
    const { width, height } = surface.size;
    if (!surface.pose) return null;
    return {
      id: info.id, pose: surface.pose, meters: surface.meters, span: surface.span, minMeters: info.minMeters, maxMeters: info.maxMeters,
      aspect: width > 0 ? height / width : 0, movable: movable(board.layout, info.id), anchor,
      grabDelay: grabDelayOf(board.layout, board.settings.options, info.id), handle: surface.handle, width, height,
    };
  }

  // 悬浮窗口宽度与布局和清单同步：未显示时也采用布局宽度(缩放中途被隐藏时不保留中间宽度)
  private size(slot: Slot, surface: Surface, info: PanelInfo): void {
    surface.setFullWidth(fullWidthOf(info));
    const meters = metersOf(this.deps.board.layout, info);
    if (meters === slot.sized && slot.visible) return;
    surface.setMeters(meters);
    slot.sized = meters;
  }

  // 应显示的附着面板：宽度与布局同步，
  // 悬浮窗口待命、页面画着；world 是它这一帧在面板空间里的姿态，
  // 为 null(设备不在、未抬手)时隐藏，否则随设备定位并显示。返回其本帧的形状，未显示时为 null
  private showOn(slot: Slot, surface: Surface, info: PanelInfo, anchor: Mount, world: Mat34 | null): StageShape | null {
    this.size(slot, surface, info);
    surface.setStandby(true);
    slot.standby = true;
    this.paint(slot, true);
    const mount = this.mounts[anchor];
    if (!world || !mount || !slot.relative) {
      if (!slot.visible) return null;
      surface.setShown(false);
      slot.visible = surface.visible;
      return null;
    }
    surface.setRiding(mount.device, slot.relative, world, this.deps.native);
    if (!slot.visible) {
      surface.setShown(true);
      if (!surface.visible) throw new Error('overlay did not show');
      slot.visible = true;
    }
    return this.shape(surface, info, anchor);
  }

  // 应显示的固定于空间的面板：宽度和位置与布局同步，未显示时予以显示并使页面开始绘制。返回其本帧的形状
  private show(slot: Slot, surface: Surface, info: PanelInfo, head: Mat34, list: readonly PanelInfo[], shown: ReadonlySet<string>): StageShape | null {
    const { board } = this.deps;
    surface.setStandby(false);
    slot.standby = false;
    this.size(slot, surface, info);
    let pose = recordOf(board.layout, info.id)?.pose ?? null;
    if (pose !== slot.placed || !slot.visible) {
      if (slot.visible ? pose === null : needsArrange(board.settings.options.recenter, pose, head)) {
        const others: Vec3[] = [];
        for (const p of list) {
          const other = p.id !== info.id && shown.has(p.id) && anchorOf(board.layout, p.id) === 'world' ? recordOf(board.layout, p.id)?.pose : null;
          if (other) others.push(position(other));
        }
        const arranged = arrange(head, info.spawn, others);
        board.change(layout => place(layout, info.id, arranged));
        pose = recordOf(board.layout, info.id)?.pose ?? arranged;
      }
      if (pose) surface.setPose(pose);
      slot.placed = pose;
    }
    if (!slot.visible) {
      surface.setShown(true);
      if (!surface.visible) throw new Error('overlay did not show');
      slot.visible = true;
    }
    this.paint(slot, true);
    return this.shape(surface, info, 'world');
  }

  // 被抓取的面板移动到面板空间中的 pose：附着面板换算为相对设备的变换，设备不在时不处理。
  // held = 仍在抓取：附着面板记录该姿态，下一帧以其为准
  private move(slot: Slot, pose: Mat34, held: boolean): void {
    if (slot.anchor === 'world') return void slot.surface?.setPose(pose);
    const mount = this.mounts[slot.anchor];
    slot.carried = held && mount ? pose : null;
    if (!mount) return;
    slot.relative = relativeTo(pose, mount.pose);
    slot.surface?.setRiding(mount.device, slot.relative, pose, this.deps.native);
  }

  // 执行交互算出的一条指令
  execute(command: PanelCommand): void {
    const slot = this.slots.get(command.id);
    if (!slot) return;
    const { board } = this.deps;
    try {
      switch (command.kind) {
        case 'input':
          slot.feed?.input(command.event);
          break;
        case 'pose':
          this.move(slot, command.pose, true);
          break;
        case 'meters':
          slot.surface?.setMeters(command.meters);
          break;
        case 'drop': {
          this.move(slot, command.pose, false);
          const kept = slot.anchor === 'world' ? command.pose : slot.relative;
          if (kept) board.change(layout => place(layout, command.id, kept));
          slot.placed = recordOf(board.layout, command.id)?.pose ?? null;
          break;
        }
        case 'resize': {
          board.change(layout => setPanel(layout, board.list, command.id, { meters: command.meters }));
          const info = board.list.find(p => p.id === command.id);
          if (!info) break;
          slot.sized = metersOf(board.layout, info);
          slot.surface?.setMeters(slot.sized);
          break;
        }
      }
    } catch (e) {
      this.fault(slot, e);
    }
  }

  // 逐块向 SteamVR 提交纹理；出错后仍处于暂停期的面板不提交
  submit(): void {
    const now = performance.now();
    for (const slot of [...this.slots.values()]) {
      if (now < slot.restUntil) continue;
      try {
        slot.surface?.submit();
      } catch (e) {
        this.fault(slot, e);
      }
    }
  }
}
