// 手柄输入面板的显示：一块面板(清单声明了 panel.pieces)的页面切分为若干块，手柄输入期间各块跟随头显或一只手，正面朝向眼睛；
// 退出时隐藏，页面停止绘制。长按左摇杆尚未进入时，左手旁显示进度圆环。
// 页面仅打开一页，纹理复制一次(Surface)，同一张纹理提交给每一块的悬浮窗口，各块仅显示纹理中自身的范围。
// 页面的生命周期长于 SteamVR 的连接：断开时仅释放悬浮窗口和纹理；面板不存在或更换时关闭页面。
// 出错仅影响该面板自身：暂停后重试，短时间内多次出错则停用，直到面板更换或重新连接；显卡设备丢失时才向上抛出(由会话断开并重连)。

import type { LogLevel, PadInput, PanelFeed, PanelInfo, PanelPiece } from '@konkon-lab/foxpanel-sdk';
import { GpuLost } from '../../_shared/d3d/com.ts';
import type { Handle } from '../../_shared/openvr/base.ts';
import { position } from '../../_shared/openvr/mat.ts';
import { errorText } from '../../_shared/util.ts';
import type { Gpu, Vr } from './api.ts';
import { Faults } from './faults.ts';
import { piecePose } from './geometry.ts';
import { ringImage } from './ring.ts';
import type { Mounts } from './stage.ts';
import { APP_KEY, overlayKey, Surface } from './surface.ts';

const PIECE_SORT = 20;                 // 各块的排序，显示在面板和指针圆点之上
const RING_METERS = 0.05;              // 进度圆环的宽度(米)
const RING_AT = [0, 0.06, 0.02];       // 进度圆环的中心在左手柄坐标系中的位置(米)
const RING_STEPS = 48;                 // 进度圆环一圈的重绘格数

// 第 index 块的悬浮窗口在 SteamVR 中的键；第 0 块使用该面板的键
export const pieceKey = (id: string, index: number): string => (index === 0 ? overlayKey(id) : `${overlayKey(id)}.${index}`);
export const RING_KEY = `${APP_KEY}:pad.ring`;

export interface PadViewDeps {
  open(id: string): PanelFeed;                      // 打开一块面板的页面(离屏、提交帧)
  log(text: string, level?: LogLevel): void;
  everyFrame: boolean;                              // 纹理是否在每个显示帧提交给 SteamVR
}

// 连接期间的悬浮窗口：各块(第 0 块由 Surface 持有)和进度圆环
interface Shown {
  surface: Surface;
  mirrors: Handle[];
  ring: Handle;
  ringStep: number;                  // 进度圆环当前绘制的格数；-1 = 未显示
}

export class PadView {
  private readonly deps: PadViewDeps;
  private vr: Vr | null = null;
  private gpu: Gpu | null = null;
  private info: PanelInfo | null = null;   // 已打开页面的面板
  private feed: PanelFeed | null = null;
  private shown: Shown | null = null;
  private on = false;                      // 各块处于显示状态，页面正在绘制
  private readonly faults = new Faults();  // 出错的次数和出错后的暂停
  private disabled = false;                // 因多次出错而停用

  constructor(deps: PadViewDeps) {
    this.deps = deps;
  }

  // 是否因多次出错而停用
  get stopped(): boolean {
    return this.disabled;
  }

  // 已连接 SteamVR：清除出错记录，停用的面板重试
  attach(vr: Vr, gpu: Gpu): void {
    this.forgive();
    this.vr = vr;
    this.gpu = gpu;
  }

  // 已断开 SteamVR：释放悬浮窗口和纹理，页面停止绘制
  detach(): void {
    this.dispose();
    this.vr = null;
    this.gpu = null;
  }

  // 释放悬浮窗口、关闭页面并清除出错记录
  clear(): void {
    this.close();
    this.info = null;
    this.forgive();
  }

  // 释放悬浮窗口并关闭页面
  private close(): void {
    this.dispose();
    this.feed?.close();
    this.feed = null;
  }

  // 清除出错记录，解除停用
  private forgive(): void {
    this.faults.clear();
    this.disabled = false;
  }

  // 出错一次：记录一行警告，释放悬浮窗口，暂停后重试；短时间内多次出错则停用并关闭页面(见 faults.ts)。
  // 显卡设备丢失不计入该面板，原样向上抛出
  private fault(id: string, e: unknown): void {
    if (e instanceof GpuLost) throw e;
    this.deps.log(`pad view ${id}: ${errorText(e)}`, 'warn');
    this.dispose();
    if (!this.faults.add(performance.now())) return;
    this.disabled = true;
    this.close();
    this.deps.log(`pad view ${id}: stopped after repeated errors`, 'warn');
  }

  // 向页面发送一个手柄输入的事件
  send(pad: PadInput): void {
    this.feed?.input({ kind: 'pad', pad });
  }

  // 每个显示帧调用一次：info 是手柄输入面板(不存在时为 null)；on 表示处于手柄输入；progress 是进入前长按的进度(0–1)；mounts 是各设备本帧的状态
  frame(info: PanelInfo | null, on: boolean, progress: number, mounts: Mounts): void {
    if (info !== this.info && (info?.id !== this.info?.id || !samePieces(info, this.info))) this.clear();
    this.info = info;
    if (!info || !this.vr || !this.gpu || this.disabled || this.faults.resting(performance.now())) return;
    try {
      const feed = this.feed ?? this.openPage(info);
      this.shown ??= this.build(this.vr, this.gpu, info, feed);
      this.place(this.vr, this.shown, info, on, mounts);
      this.showRing(this.vr, this.shown, on ? 0 : progress, mounts);
    } catch (e) {
      this.fault(info.id, e);
    }
  }

  // 提交纹理
  submit(): void {
    if (!this.info) return;
    try {
      this.shown?.surface.submit();
    } catch (e) {
      this.fault(this.info.id, e);
    }
  }

  // 打开页面：初始停止绘制，进入手柄输入时才绘制。页面出错或失效时关闭并计为一次出错，暂停后重新打开
  private openPage(info: PanelInfo): PanelFeed {
    const feed = this.deps.open(info.id);
    this.feed = feed;
    feed.setPainting(false);
    feed.onState((state, detail) => {
      if (this.feed !== feed || (state !== 'failed' && state !== 'gone')) return;
      this.close();
      this.fault(info.id, detail ?? state);
    });
    return feed;
  }

  // 创建各块的悬浮窗口(初始隐藏)并设置宽度、显示范围和排序；中途出错时释放已创建的部分
  private build(vr: Vr, gpu: Gpu, info: PanelInfo, feed: PanelFeed): Shown {
    const made: Handle[] = [];
    try {
      const mirrors = info.pieces.slice(1).map((piece, i) => {
        const h = vr.overlay(pieceKey(info.id, i + 1), `FoxPanel ${info.id} ${i + 1}`);
        made.push(h);
        this.shape(vr, h, info, piece);
        return h;
      });
      const ring = vr.overlay(RING_KEY, 'FoxPanel pad ring');
      made.push(ring);
      vr.setWidth(ring, RING_METERS);
      vr.setSortOrder(ring, PIECE_SORT);
      const first = info.pieces[0];
      if (!first) throw new Error('no pieces');
      const surface = new Surface(vr, gpu, {
        key: pieceKey(info.id, 0), name: `FoxPanel ${info.id}`, meters: first.meters, fullWidth: Math.round(info.width * info.scale),
        everyFrame: this.deps.everyFrame, mirrors,
      }, feed, text => this.deps.log(`vr: ${info.id} ${text}`));
      this.shape(vr, surface.handle, info, first);
      return { surface, mirrors, ring, ringStep: -1 };
    } catch (e) {
      for (const h of made) try { vr.destroy(h); } catch { /* SteamVR 已退出 */ }
      throw e;
    }
  }

  // 设置一块的宽度、显示范围和排序
  private shape(vr: Vr, h: Handle, info: PanelInfo, piece: PanelPiece): void {
    const [x, y, w, height] = piece.rect;
    vr.setWidth(h, piece.meters);
    vr.setBounds(h, x / info.width, y / info.height, (x + w) / info.width, (y + height) / info.height);
    vr.setSortOrder(h, PIECE_SORT);
  }

  // 手柄输入期间将各块放置于所跟随的设备旁并显示，页面绘制；其余时间隐藏，页面停止绘制。头显姿态无效时本帧不移动
  private place(vr: Vr, shown: Shown, info: PanelInfo, on: boolean, mounts: Mounts): void {
    if (on !== this.on) {
      this.on = on;
      this.feed?.setPainting(on);
    }
    shown.surface.setShown(on);   // SteamVR 未能显示或隐藏时，下一帧重试
    const head = mounts.head;
    if (!on || !head) return;
    const eye = position(head.pose);
    info.pieces.forEach((piece, i) => {
      const device = mounts[piece.anchor];
      if (!device) return;
      const pose = piecePose(device.pose, piece.at, eye);
      if (i === 0) shown.surface.setPose(pose);
      else {
        const h = shown.mirrors[i - 1];
        if (h !== undefined) vr.place(h, pose);
      }
    });
  }

  // 进度圆环：progress 大于 0 时显示在左手旁并按格重绘，否则隐藏
  private showRing(vr: Vr, shown: Shown, progress: number, mounts: Mounts): void {
    const { left, head } = mounts;
    if (progress <= 0 || !left || !head) {
      if (shown.ringStep >= 0) vr.hide(shown.ring);
      shown.ringStep = -1;
      return;
    }
    const step = Math.min(RING_STEPS, Math.ceil(progress * RING_STEPS));
    vr.place(shown.ring, piecePose(left.pose, RING_AT, position(head.pose)));
    if (step === shown.ringStep) return;
    const image = ringImage(step / RING_STEPS);
    const err = vr.setPixels(shown.ring, image.rgba, image.width, image.height);
    if (err !== 0) this.deps.log(`pad ring texture failed: ${err}`, 'warn');
    if (shown.ringStep < 0) vr.show(shown.ring);
    shown.ringStep = step;
  }

  // 释放悬浮窗口和纹理，页面停止绘制
  private dispose(): void {
    const { shown, vr } = this;
    this.shown = null;
    if (this.on) this.feed?.setPainting(false);
    this.on = false;
    if (!shown) return;
    shown.surface.dispose();
    for (const h of [...shown.mirrors, shown.ring]) try { vr?.destroy(h); } catch { /* SteamVR 已退出 */ }
  }
}

// 两块面板的切分方式是否相同
function samePieces(a: PanelInfo | null, b: PanelInfo | null): boolean {
  if (!a || !b) return a === b;
  return a.width === b.width && a.height === b.height && a.scale === b.scale && JSON.stringify(a.pieces) === JSON.stringify(b.pieces);
}
