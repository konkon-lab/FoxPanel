// 手柄输入面板的显示：一块面板(清单声明了 panel.pieces)的页面切分为若干块，手柄输入期间各块跟随头显或一只手，正面朝向眼睛；
// 退出时隐藏，页面停止绘制。长按左摇杆尚未进入时，左手旁显示进度圆环。
// 页面仅打开一页，各块是来源相同(这块面板的页面)、显示范围不同的几个悬浮层，画面由运行时贴。
// 页面的生命周期长于 SteamVR 的连接：断开时仅拿掉悬浮层；面板不存在或更换时关闭页面。
// 出错(页面出错)仅影响该面板自身：暂停后重试，短时间内多次出错则停用，直到面板更换或重新连接。

import type { LogLevel, PadInput, PanelFeed, PanelInfo, PanelPiece } from '@konkon-lab/foxpanel-sdk';
import { position } from '../../_shared/mat.ts';
import { errorText } from '../../_shared/util.ts';
import { Faults } from './faults.ts';
import { piecePose } from './geometry.ts';
import { ringImage } from './ring.ts';
import type { Mounts } from './stage.ts';
import { panelKey, Surface } from './surface.ts';
import type { Vr } from './xr.ts';

const PIECE_SORT = 20;                 // 各块的排序，显示在面板和指针圆点之上
const RING_METERS = 0.05;              // 进度圆环的宽度(米)
const RING_AT = [0, 0.06, 0.02];       // 进度圆环的中心在左手柄坐标系中的位置(米)
const RING_STEPS = 48;                 // 进度圆环一圈的重绘格数

// 第 index 块的悬浮层的键；第 0 块使用该面板的键
export const pieceKey = (id: string, index: number): string => (index === 0 ? panelKey(id) : `${panelKey(id)}.${index}`);
export const RING_KEY = 'pad.ring';    // 进度圆环的悬浮层的键，也是它的图像的名字

export interface PadViewDeps {
  open(id: string): PanelFeed;                      // 打开一块面板的页面(离屏、提交帧)
  log(text: string, level?: LogLevel): void;
  everyFrame: boolean;                              // 纹理是否在每个显示帧提交给 SteamVR
}

// 连接期间的悬浮层：各块和进度圆环
interface Shown {
  pieces: Surface[];
  ringStep: number;                  // 进度圆环当前绘制的格数；-1 = 未显示
}

export class PadView {
  private readonly deps: PadViewDeps;
  private vr: Vr | null = null;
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
  attach(vr: Vr): void {
    this.forgive();
    this.vr = vr;
  }

  // 已断开 SteamVR：拿掉悬浮层，页面停止绘制
  detach(): void {
    this.dispose();
    this.vr = null;
  }

  // 拿掉悬浮层、关闭页面并清除出错记录
  clear(): void {
    this.close();
    this.info = null;
    this.forgive();
  }

  // 拿掉悬浮层并关闭页面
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

  // 出错一次：记录一行警告，拿掉悬浮层，暂停后重试；短时间内多次出错则停用并关闭页面(见 faults.ts)
  private fault(id: string, e: unknown): void {
    this.deps.log(`pad view ${id}: ${errorText(e)}`, 'warn');
    this.dispose();
    if (!this.faults.add(performance.now())) return;
    this.disabled = true;
    this.close();
    this.deps.log(`pad view ${id}: stopped after repeated errors`, 'warn');
  }

  // 向页面发送一个手柄输入的事件
  send(pad: PadInput): void {
    this.feed?.input({ kind: 'signal', data: pad });
  }

  // 每个显示帧调用一次：info 是手柄输入面板(不存在时为 null)；on 表示处于手柄输入；progress 是进入前长按的进度(0–1)；mounts 是各设备本帧的状态
  frame(info: PanelInfo | null, on: boolean, progress: number, mounts: Mounts): void {
    if (info !== this.info && (info?.id !== this.info?.id || !samePieces(info, this.info))) this.clear();
    this.info = info;
    const { vr } = this;
    if (!info || !vr || this.disabled || this.faults.resting(performance.now())) return;
    try {
      const feed = this.feed ?? this.openPage(info);
      this.shown ??= this.build(vr, info, feed);
      this.place(this.shown, info, on, mounts);
      this.showRing(vr, this.shown, on ? 0 : progress, mounts);
    } catch (e) {
      this.fault(info.id, e);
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

  // 建各块的悬浮层(隐藏)：宽度、显示范围、排序；进度圆环的悬浮层(隐藏)。
  // 第 0 块的宽度随纹理宽度等比变化，其余各块的宽度固定为清单里的 meters
  private build(vr: Vr, info: PanelInfo, feed: PanelFeed): Shown {
    if (info.pieces.length === 0) throw new Error('no pieces');
    const pieces = info.pieces.map((piece, i) => new Surface(vr.layers, {
      key: pieceKey(info.id, i), name: i === 0 ? `FoxPanel ${info.id}` : `FoxPanel ${info.id} ${i}`, source: { panel: info.id },
      meters: piece.meters, ...(i === 0 ? { fullWidth: Math.round(info.width * info.scale) } : {}), everyFrame: this.deps.everyFrame, bounds: boundsOf(info, piece), sort: PIECE_SORT,
    }, feed));
    vr.layers.put({ key: RING_KEY, name: 'FoxPanel pad ring', source: { image: RING_KEY }, place: null, meters: RING_METERS, sort: PIECE_SORT, shown: false });
    return { pieces, ringStep: -1 };
  }

  // 手柄输入期间将各块放置于所跟随的设备旁并显示，页面绘制；其余时间隐藏，页面停止绘制。头显姿态无效时本帧不移动
  private place(shown: Shown, info: PanelInfo, on: boolean, mounts: Mounts): void {
    if (on !== this.on) {
      this.on = on;
      this.feed?.setPainting(on);
    }
    for (const piece of shown.pieces) piece.setShown(on);
    const head = mounts.head;
    if (!on || !head) return;
    const eye = position(head.pose);
    info.pieces.forEach((piece, i) => {
      const device = mounts[piece.anchor];
      if (device) shown.pieces[i]?.setPose(piecePose(device.pose, piece.at, eye));
    });
  }

  // 进度圆环：progress 大于 0 时显示在左手旁并按格换图像，否则隐藏
  private showRing(vr: Vr, shown: Shown, progress: number, mounts: Mounts): void {
    const { left, head } = mounts;
    if (progress <= 0 || !left || !head) {
      vr.layers.patch(RING_KEY, { shown: false });
      shown.ringStep = -1;
      return;
    }
    const step = Math.min(RING_STEPS, Math.ceil(progress * RING_STEPS));
    if (step !== shown.ringStep) vr.image(RING_KEY, ringImage(step / RING_STEPS));
    shown.ringStep = step;
    vr.layers.patch(RING_KEY, { place: { space: vr.space, mat: piecePose(left.pose, RING_AT, position(head.pose)) }, shown: true });
  }

  // 拿掉悬浮层，页面停止绘制
  private dispose(): void {
    const { shown, vr } = this;
    this.shown = null;
    if (this.on) this.feed?.setPainting(false);
    this.on = false;
    if (!shown) return;
    for (const piece of shown.pieces) piece.dispose();
    vr?.layers.remove(RING_KEY);
  }
}

// 一块在纹理里的范围(0–1，顶部为 0)
function boundsOf(info: PanelInfo, piece: PanelPiece): readonly [number, number, number, number] {
  const [x, y, w, h] = piece.rect;
  return [x / info.width, y / info.height, (x + w) / info.width, (y + h) / info.height];
}

// 两块面板的切分方式是否相同
function samePieces(a: PanelInfo | null, b: PanelInfo | null): boolean {
  if (!a || !b) return a === b;
  return a.width === b.width && a.height === b.height && a.scale === b.scale && JSON.stringify(a.pieces) === JSON.stringify(b.pieces);
}
