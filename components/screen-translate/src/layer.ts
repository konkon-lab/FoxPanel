// 译文的悬浮层：覆盖原文，固定在空间中或附着于头显，画面来自译文页(本组件的画布页面，由 VR 运行时直接贴到悬浮层上)。
// 将待绘制的内容发送给译文页；译文页回执「该版本已按此宽高绘制完成」。页面仅在画面变化时出帧，包含该版本内容的帧可能早于回执到达，
// 因此收到回执时令页面重绘一帧；回执之后 SHOW_MS、运行时报的纹理宽高比和页面相符时悬浮层才显示，显示后页面继续绘制 LINGER_MS 再停止，
// 下次发送内容时恢复。页面宽高以回执为准，不等待宿主上报尺寸。
// 打开着译文页时悬浮层待命(不显示时运行时也照常复制页面的帧)。译文页在每次连接 SteamVR 后首次截图时打开，断开时关闭(销毁页面)、
// 撤掉悬浮层；页面无法打开或被宿主回收时释放把手(悬浮层留着最后的画面)，下次截图时重新打开。

import type { CanvasFeed, LogLevel, XrLayer, XrLayerState, XrPlace } from '@konkon-lab/foxpanel-sdk';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import type { Block, Sheet } from './blocks.ts';
import type { Drawn } from './channels.ts';
import { inView, type Placement } from './frame.ts';
import type { Display } from './settings.ts';

export const RESULT_SORT = 5;     // 译文的排序：画在面板上面、角标下面
export const SHEET_FPS = 10;      // 译文页的帧率上限
export const SHOW_MS = 200;       // 回执之后过这么久(毫秒)才显示：回执后页面重绘的一帧经宿主交给运行时、复制到纹理所需的时间
export const LINGER_MS = 500;     // 译文显示后页面继续绘制的时长(毫秒)：回执前后传输中的帧可能仍是上一版画面
export const ACK_MS = 3000;       // 内容发送后超过此时长(毫秒)仍未收到匹配的回执时，记录一行错误并停止绘制
export const FRAME_MS = 2000;     // 回执到达后超过此时长(毫秒)运行时仍没有宽高比相符的纹理时，记录一行错误并停止绘制
export const SIZE_SLACK = 4;      // 回执中页面宽、高与请求值之差均不超过此像素数时视为匹配(屏幕缩放非整数倍时宿主会将离屏窗口调整几个像素)
const SHAPE_SLACK = 0.02;         // 纹理宽高比与页面宽高比之差不超过此值时，才视为当前版本页面的画面

export interface Size {
  width: number;
  height: number;
}

export interface LayerDeps {
  now(): number;                       // 现在的时间(毫秒)
  log(text: string, level?: LogLevel): void;
  key: string;                         // 悬浮层的键
  entry: string;                       // 译文页在组件包里的入口
  open(size: Size): CanvasFeed;        // 打开译文页(已打开时复用)，页面尺寸为该宽高(CSS 像素)
  send(sheet: Sheet): void;            // 把一版内容发给译文页
  display(): Display;                  // 译文怎么显示的设置
  set(layers: XrLayer[]): void;        // 写这个悬浮层的期望状态(空数组 = 撤掉)
  state(): XrLayerState | null;        // 最新一帧这个悬浮层的情况
}

export class Layer {
  private readonly deps: LayerDeps;
  private connected = false;                 // 连着 SteamVR
  private feed: CanvasFeed | null = null;
  private size: Size | null = null;          // 译文页的宽高(CSS 像素)；还没开过时为 null
  private place: XrPlace | null = null;      // 悬浮层的位置；这次连接里还没截过图时为 null
  private meters = 0;                        // 悬浮层的宽度(米)
  private rev = 0;                           // 发给译文页的最近一版
  private blocks: Block[] = [];              // 该版本的内容
  private acked = false;                     // 最近一版的回执到了
  private ackBy: number | null = null;       // 最近一版回执的截止时间(毫秒)；已到达或已超时后为 null
  private showAt: number | null = null;      // 回执之后最早显示的时间(毫秒)；未在等待时为 null
  private frameBy: number | null = null;     // 回执后纹理就绪的截止时间(毫秒)；未在等待时为 null
  private stray: Drawn | null = null;        // 最近一个版本对、宽高不对的回执(写进日志用)
  private ready = false;                     // 纹理上是这次截图的画面
  private allowed = true;                    // 允许显示(取景期间不允许)
  private shown = false;                     // 期望状态里显示着
  private painting = false;                  // 译文页正在绘制
  private lingerUntil: number | null = null; // 停止绘制的时间(毫秒)；无需停止时为 null
  private written = '';                      // 写过的期望状态(比较用)

  constructor(deps: LayerDeps) {
    this.deps = deps;
  }

  // 连上了 SteamVR
  attach(): void {
    this.connected = true;
  }

  // 断开了：关闭译文页，撤掉悬浮层
  detach(): void {
    if (!this.connected) return;
    this.connected = false;
    this.close();
    this.blocks = [];
    this.ready = false;
    this.place = null;
    this.publish();
  }

  // 关闭译文页(销毁页面)，下次截图时重新打开
  close(): void {
    this.feed?.close();
    this.feed = null;
    this.painting = false;
    this.acked = false;
    this.ackBy = null;
    this.showAt = null;
    this.frameBy = null;
    this.lingerUntil = null;
    this.publish();
  }

  // 悬浮层显示且译文页已打开：此时发送的内容可见。页面被宿主回收后悬浮层仅保留最后的画面、无法更新，不计入
  get live(): boolean {
    return this.shown && this.feed !== null;
  }

  // 新一次截图的译文位于 quad，页面尺寸为 size；悬浮层保持隐藏，待本次内容绘制完成后显示。
  // 设置为跟随视线时悬浮层附着于头显、位于视野正中，与头显的距离根据 quad 和取图时的头显姿态 quad.head 计算
  open(quad: Placement & { head: Mat34 }, size: Size): void {
    if (!this.connected) return;
    this.ready = false;
    this.place = this.deps.display().pin === 'head' ? { device: 'head', mat: inView(quad.head, quad.pose) } : { space: 'standing', mat: quad.pose };
    this.meters = quad.meters;
    this.size = size;
    if (this.feed) this.feed.resize(size.width, size.height);
    else this.feed = this.join(this.deps.open(size));
    this.publish();
  }

  // 按给定的块绘制译文页
  draw(blocks: Block[]): void {
    if (!this.connected || !this.feed) return;
    this.put(blocks);
  }

  // 设置是否允许显示
  show(on: boolean): void {
    this.allowed = on;
    this.publish();
  }

  // 隐藏悬浮层并清空页面
  clear(): void {
    this.ready = false;
    if (this.connected && this.feed) this.put([]);
    else this.blocks = [];
    this.publish();
  }

  // 译文页的回执：仅接受最近一版且宽高匹配的回执；首个有效回执到达时令页面重绘一帧，SHOW_MS 之后显示
  drawn(ack: Drawn): void {
    const { size, feed } = this;
    if (!this.connected || !feed || !size || ack.rev !== this.rev || this.acked) return;
    if (Math.abs(ack.width - size.width) > SIZE_SLACK || Math.abs(ack.height - size.height) > SIZE_SLACK) {
      this.stray = ack;
      return;
    }
    const now = this.deps.now();
    this.acked = true;
    this.ackBy = null;
    this.showAt = now + SHOW_MS;
    this.frameBy = now + FRAME_MS;
    // 由停画到画时宿主让页面重画一帧
    feed.setPainting(false);
    feed.setPainting(true);
    this.painting = true;
  }

  // 译文页(重新)加载完成：重新发送最近一版内容
  resend(): void {
    if (!this.connected || !this.feed || !this.size) return;
    this.acked = false;
    this.ackBy = this.deps.now() + ACK_MS;
    this.showAt = null;
    this.frameBy = null;
    this.lingerUntil = null;
    this.paint(true);
    this.deps.send({ rev: this.rev, ...this.size, backdrop: this.deps.display().backdrop, blocks: this.blocks });
  }

  // 每帧调用一次：回执之后到了时间、纹理的宽高比和页面相符时显示；各项计时到期时记日志、停止绘制
  tick(): void {
    if (!this.connected) return;
    const now = this.deps.now();
    if (this.acked && this.showAt !== null && now >= this.showAt && this.fits()) {
      this.ready = true;
      this.showAt = null;
      this.frameBy = null;
      this.lingerUntil ??= now + LINGER_MS;
    }
    this.publish();
    // 页面加载期间不计时
    if (this.ackBy !== null && this.feed?.state === 'loading') this.ackBy = now + ACK_MS;
    if (this.ackBy !== null && now >= this.ackBy) {
      this.ackBy = null;
      const { size, stray } = this;
      const got = stray && stray.rev === this.rev ? `, it drew at ${stray.width}x${stray.height}` : '';
      this.deps.log(`the translation page did not draw revision ${this.rev} at ${size?.width}x${size?.height} in ${ACK_MS} ms${got}`, 'error');
      this.paint(false);
    }
    if (this.frameBy !== null && now >= this.frameBy) {
      this.frameBy = null;
      this.showAt = null;
      this.deps.log(`the translation page drew revision ${this.rev} but no frame of it reached the layer in ${FRAME_MS} ms`, 'error');
      this.paint(false);
    }
    if (this.lingerUntil !== null && now >= this.lingerUntil) {
      this.lingerUntil = null;
      this.paint(false);
    }
  }

  // 运行时报的纹理宽高比和页面的相符
  private fits(): boolean {
    const state = this.deps.state();
    const { size } = this;
    return state !== null && size !== null && state.width > 0 && state.height > 0
      && Math.abs(state.width / state.height - size.width / size.height) <= SHAPE_SLACK;
  }

  // 发一版新的内容
  private put(blocks: Block[]): void {
    const { size } = this;
    if (!size) return;
    // 页面为空时纹理上无需保留的画面：待本版绘制完成后再显示
    if (!this.blocks.length) this.ready = false;
    this.rev++;
    this.blocks = blocks;
    this.acked = false;
    this.stray = null;
    this.ackBy = this.deps.now() + ACK_MS;
    this.showAt = null;
    this.frameBy = null;
    this.lingerUntil = null;
    this.paint(true);
    this.deps.send({ rev: this.rev, ...size, backdrop: this.deps.display().backdrop, blocks });
  }

  // 关联译文页；页面无法打开(failed)或被宿主回收(gone)时记录一行日志并释放句柄，下次截图时重新打开。
  // 复用的页面绘制状态未知，视为已停止绘制，发送内容时再启动绘制
  private join(feed: CanvasFeed): CanvasFeed {
    feed.onState((state, detail) => {
      if (this.feed !== feed || (state !== 'failed' && state !== 'gone')) return;
      if (state === 'failed') this.deps.log(`the translation page cannot open: ${detail ?? 'unknown'}`, 'error');
      else this.deps.log(`the translation page is gone: ${detail ?? 'unknown'}`, 'warn');
      this.close();
    });
    this.painting = false;
    return feed;
  }

  // 按条件写悬浮层：纹理为本次截图的画面、允许显示且内容非空时显示；译文页开着时待命。这次连接里还没截过图时没有悬浮层
  private publish(): void {
    const { place } = this;
    this.shown = place !== null && this.ready && this.allowed && this.blocks.length > 0;
    const layers: XrLayer[] = place ? [{
      key: this.deps.key,
      name: 'FoxPanel translation',
      source: { canvas: this.deps.entry },
      place,
      meters: this.meters,
      sort: RESULT_SORT,
      shown: this.shown,
      standby: this.feed !== null,
    }] : [];
    const text = JSON.stringify(layers);
    if (text === this.written) return;
    this.written = text;
    this.deps.set(layers);
  }

  // 启动或停止译文页绘制；状态未变化时不发送通知
  private paint(on: boolean): void {
    if (!this.feed || this.painting === on) return;
    this.painting = on;
    this.feed.setPainting(on);
  }
}
