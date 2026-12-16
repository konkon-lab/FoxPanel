// 译文悬浮窗口：覆盖取景矩形的悬浮窗口，固定在空间中或附着于头显，画面来自译文页(本组件的画布页面)。
// 将待绘制的内容发送给译文页，接收其提交的帧(仅保留最新一帧)，复制到常驻纹理后提交给 SteamVR。
// 译文页回执「该版本已按此宽高绘制完成」；页面仅在画面变化时出帧，包含该版本内容的帧可能早于回执到达，
// 因此收到回执时令页面重绘一帧，回执之后到达的帧复制完成后悬浮窗口才显示；显示后页面继续绘制 LINGER_MS 再停止，
// 下次发送内容时恢复。页面宽高以回执为准，不等待宿主上报尺寸。
// 译文页在每次连接 SteamVR 后首次截图时打开，断开时关闭(销毁页面)；页面无法打开或被宿主回收时释放句柄，下次截图时重新打开。
// 纹理和查询随连接创建和释放。单帧复制失败(显卡设备未丢失)时仅舍弃该帧，SteamVR 拒绝纹理时不显示译文，各记录一行错误。

import type { CanvasFeed, LogLevel, PanelFrame } from '@konkon-lab/foxpanel-sdk';
import type { Handle } from '../../_shared/openvr/base.ts';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import { HMD_DEVICE } from '../../_shared/openvr/structs.ts';
import { errorText } from '../../_shared/util.ts';
import type { SnapGpu, SnapVr } from './api.ts';
import type { Block, Sheet } from './blocks.ts';
import type { Drawn } from './channels.ts';
import { inView, type Placement } from './frame.ts';
import type { Display } from './settings.ts';

export const RESULT_SORT = 5;     // 译文的排序：画在面板上面、角标下面
export const SHEET_FPS = 10;      // 译文页的帧率上限
export const LINGER_MS = 500;     // 译文显示后页面继续绘制的时长(毫秒)：回执前后传输中的帧可能仍是上一版画面
export const ACK_MS = 3000;       // 内容发送后超过此时长(毫秒)仍未收到匹配的回执时，记录一行错误并停止绘制
export const FRAME_MS = 2000;     // 回执到达后超过此时长(毫秒)仍无后续帧完成复制时，记录一行错误并停止绘制
export const SIZE_SLACK = 4;      // 回执中页面宽、高与请求值之差均不超过此像素数时视为匹配(屏幕缩放非整数倍时宿主会将离屏窗口调整几个像素)
const SHAPE_SLACK = 0.02;         // 帧宽高比与页面宽高比之差不超过此值时，才视为当前版本页面的帧

export interface Size {
  width: number;
  height: number;
}

export type LayerVr = Pick<SnapVr, 'overlay' | 'destroy' | 'show' | 'hide' | 'setWidth' | 'setSortOrder' | 'setTexture' | 'setPremultiplied' | 'place' | 'placeOn'>;
export type LayerGpu = Pick<SnapGpu, 'createQuery' | 'createTexture' | 'beginCopy' | 'done' | 'release' | 'closeHandle' | 'lost'>;

export interface LayerDeps {
  now(): number;                       // 现在的时间(毫秒)
  log(text: string, level?: LogLevel): void;
  key: string;                         // 悬浮窗口的键
  open(size: Size): CanvasFeed;        // 打开译文页(已打开时复用)，页面尺寸为该宽高(CSS 像素)
  send(sheet: Sheet): void;            // 把一版内容发给译文页
  display(): Display;                  // 译文怎么显示的设置
}

// 本次连接中创建的对象
interface Link {
  vr: LayerVr;
  gpu: LayerGpu;
  overlay: Handle;
  query: unknown;
}

// 持有的一帧：fresh = 在匹配的回执之后到达且宽高比相符；dropped = 宿主已释放该帧，使用后无需归还
interface Held {
  frame: PanelFrame;
  fresh: boolean;
  dropped: boolean;
}

export class Layer {
  private readonly deps: LayerDeps;
  private link: Link | null = null;
  private feed: CanvasFeed | null = null;
  private size: Size | null = null;          // 译文页的宽高(CSS 像素)；还没开过时为 null
  private rev = 0;                           // 发给译文页的最近一版
  private blocks: Block[] = [];              // 该版本的内容
  private acked = false;                     // 最近一版的回执到了
  private ackBy: number | null = null;       // 最近一版回执的截止时间(毫秒)；已到达或已超时后为 null
  private frameBy: number | null = null;     // 回执后帧复制完成的截止时间(毫秒)；未在等待时为 null
  private stray: Drawn | null = null;        // 最近一个版本对、宽高不对的回执(写进日志用)
  private latest: Held | null = null;        // 待复制的帧
  private copying: (Held & { source: unknown }) | null = null;
  private texture: unknown = null;
  private textureSize: Size = { width: 0, height: 0 };
  private ready = false;                     // 纹理上是这次截图的画面
  private allowed = true;                    // 允许显示(取景期间不允许)
  private shown = false;
  private painting = false;                  // 译文页正在绘制
  private lingerUntil: number | null = null; // 停止绘制的时间(毫秒)；无需停止时为 null
  private copyFault: string | null = null;   // 最近一帧复制失败的原因(相同原因仅记录一行日志)；复制成功时为 null
  private refused = 0;                       // SteamVR 最近一次拒绝纹理时返回的错误码(相同错误码仅记录一行日志)；接受时为 0

  constructor(deps: LayerDeps) {
    this.deps = deps;
  }

  // 建立连接：创建悬浮窗口(隐藏)和进度查询；创建失败时释放已创建的部分并抛出异常
  attach(vr: LayerVr, gpu: LayerGpu): void {
    const overlay = vr.overlay(this.deps.key, 'FoxPanel translation');
    try {
      vr.setSortOrder(overlay, RESULT_SORT);
      vr.setPremultiplied(overlay);
      this.link = { vr, gpu, overlay, query: gpu.createQuery() };
    } catch (e) {
      try { vr.destroy(overlay); } catch { /* SteamVR 已退出 */ }
      throw e;
    }
  }

  // 即将断开：归还持有的帧，释放纹理、查询和悬浮窗口，关闭译文页；须在释放显卡设备之前调用
  detach(): void {
    const { link } = this;
    if (!link) return;
    this.link = null;
    const { vr, gpu } = link;
    const attempt = (work: () => void): void => {
      try { work(); } catch { /* 设备丢了或 SteamVR 已退出 */ }
    };
    if (this.copying) {
      const { source } = this.copying;
      attempt(() => gpu.release(source));
      this.finish(gpu, this.copying);
    }
    if (this.latest) this.finish(gpu, this.latest);
    this.copying = null;
    this.latest = null;
    attempt(() => gpu.release(this.texture));
    this.texture = null;
    this.textureSize = { width: 0, height: 0 };
    attempt(() => gpu.release(link.query));
    attempt(() => vr.destroy(link.overlay));
    this.close();
    this.blocks = [];
    this.ready = false;
    this.shown = false;
    this.copyFault = null;
    this.refused = 0;
  }

  // 关闭译文页(销毁页面)，下次截图时重新打开
  close(): void {
    this.feed?.close();
    this.feed = null;
    this.painting = false;
    this.acked = false;
    this.ackBy = null;
    this.frameBy = null;
    this.lingerUntil = null;
  }

  // 悬浮窗口显示且译文页已打开：此时发送的内容可见。页面被宿主回收后悬浮窗口仅保留最后的画面、无法更新，不计入
  get live(): boolean {
    return this.shown && this.feed !== null;
  }

  // 新一次截图的译文位于 quad，页面尺寸为 size；悬浮窗口保持隐藏，待本次内容绘制完成后显示。
  // 设置为跟随视线时悬浮窗口附着于头显、位于视野正中，与头显的距离根据 quad 和取图时的头显姿态 quad.head 计算
  open(quad: Placement & { head: Mat34 }, size: Size): void {
    const { link } = this;
    if (!link) return;
    this.ready = false;
    this.sync();
    if (this.deps.display().pin === 'head') link.vr.placeOn(link.overlay, HMD_DEVICE, inView(quad.head, quad.pose));
    else link.vr.place(link.overlay, quad.pose);
    link.vr.setWidth(link.overlay, quad.meters);
    this.size = size;
    if (this.feed) this.feed.resize(size.width, size.height);
    else this.feed = this.join(this.deps.open(size));
  }

  // 按给定的块绘制译文页
  draw(blocks: Block[]): void {
    if (!this.link || !this.feed) return;
    this.put(blocks);
  }

  // 设置是否允许显示
  show(on: boolean): void {
    this.allowed = on;
    this.sync();
  }

  // 隐藏悬浮窗口并清空页面
  clear(): void {
    this.ready = false;
    this.sync();
    if (this.link && this.feed) this.put([]);
    else this.blocks = [];
  }

  // 译文页的回执：仅接受最近一版且宽高匹配的回执；首个有效回执到达时令页面重绘一帧，以该帧用于显示
  drawn(ack: Drawn): void {
    const { size, feed } = this;
    if (!this.link || !feed || !size || ack.rev !== this.rev || this.acked) return;
    if (Math.abs(ack.width - size.width) > SIZE_SLACK || Math.abs(ack.height - size.height) > SIZE_SLACK) {
      this.stray = ack;
      return;
    }
    this.acked = true;
    this.ackBy = null;
    this.frameBy = this.deps.now() + FRAME_MS;
    // 由停画到画时宿主让页面重画一帧
    feed.setPainting(false);
    feed.setPainting(true);
    this.painting = true;
  }

  // 译文页(重新)加载完成：重新发送最近一版内容
  resend(): void {
    if (!this.link || !this.feed || !this.size) return;
    this.acked = false;
    this.ackBy = this.deps.now() + ACK_MS;
    this.frameBy = null;
    this.lingerUntil = null;
    this.paint(true);
    this.deps.send({ rev: this.rev, ...this.size, backdrop: this.deps.display().backdrop, blocks: this.blocks });
  }

  // 每个显示帧调用一次：上次复制完成时将纹理提交给 SteamVR；存在新帧时提交下一次复制。
  // 显卡设备丢失时抛出异常；其他原因复制失败的帧予以舍弃，SteamVR 拒绝纹理时该版本不视为绘制完成
  tick(): void {
    const { link } = this;
    if (!link) return;
    const { vr, gpu } = link;
    const now = this.deps.now();
    if (this.copying) {
      if (!gpu.done(link.query)) return;
      const copied = this.copying;
      this.copying = null;
      gpu.release(copied.source);
      this.finish(gpu, copied);
      const code = vr.setTexture(link.overlay, this.texture);
      if (code !== 0 && code !== this.refused) this.deps.log(`SteamVR rejected the translation texture: error ${code}`, 'error');
      this.refused = code;
      if (copied.fresh && this.acked) {
        if (code === 0) this.ready = true;
        this.frameBy = null;
        this.lingerUntil ??= now + LINGER_MS;
      }
    }
    if (this.latest) {
      const next = this.latest;
      this.latest = null;
      try {
        this.copy(link, next);
        this.copyFault = null;
      } catch (e) {
        this.finish(gpu, next);
        if (gpu.lost(e)) throw e;
        const fault = errorText(e);
        if (fault !== this.copyFault) this.deps.log(`cannot copy a frame of the translation page: ${fault}`, 'error');
        this.copyFault = fault;
      }
    }
    this.sync();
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
      this.deps.log(`the translation page drew revision ${this.rev} but no frame of it arrived in ${FRAME_MS} ms`, 'error');
      this.paint(false);
    }
    if (this.lingerUntil !== null && now >= this.lingerUntil && !this.copying) {
      this.lingerUntil = null;
      this.paint(false);
    }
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
    this.frameBy = null;
    this.lingerUntil = null;
    this.paint(true);
    this.deps.send({ rev: this.rev, ...size, backdrop: this.deps.display().backdrop, blocks });
  }

  // 关联译文页并接收其帧；页面无法打开(failed)或被宿主回收(gone)时记录一行日志并释放句柄，下次截图时重新打开。
  // 复用的页面绘制状态未知，视为已停止绘制，发送内容时再启动绘制
  private join(feed: CanvasFeed): CanvasFeed {
    feed.onFrame(frame => {
      const { link, size } = this;
      if (this.feed !== feed || !link || !size) return this.finish(link?.gpu ?? null, { frame, fresh: false, dropped: false }, feed);
      if (this.latest) this.finish(link.gpu, this.latest);
      const shaped = Math.abs(frame.width / frame.height - size.width / size.height) <= SHAPE_SLACK;
      this.latest = { frame, fresh: this.acked && shaped, dropped: false };
    });
    feed.onDrop(seq => {
      for (const held of [this.latest, this.copying]) {
        if (this.feed === feed && held?.frame.seq === seq) held.dropped = true;
      }
    });
    feed.onState((state, detail) => {
      if (this.feed !== feed || (state !== 'failed' && state !== 'gone')) return;
      if (state === 'failed') this.deps.log(`the translation page cannot open: ${detail ?? 'unknown'}`, 'error');
      else this.deps.log(`the translation page is gone: ${detail ?? 'unknown'}`, 'warn');
      if (this.latest) this.finish(this.link?.gpu ?? null, this.latest);
      this.latest = null;
      this.close();
    });
    this.painting = false;
    return feed;
  }

  // 帧使用完毕：关闭句柄；若宿主尚未释放该帧则通知宿主释放
  private finish(gpu: LayerGpu | null, held: Held, feed = this.feed): void {
    try { gpu?.closeHandle(held.frame.handle); } catch { /* 句柄已经无效 */ }
    if (!held.dropped) feed?.release(held.frame.seq);
  }

  // 提交一次复制：这一帧 → 常驻纹理(帧的尺寸变了就重建纹理；重建时纹理上不再是这次截图的画面)
  private copy(link: Link, held: Held): void {
    const { width, height } = held.frame;
    if (width !== this.textureSize.width || height !== this.textureSize.height) {
      link.gpu.release(this.texture);
      this.texture = null;
      this.textureSize = { width: 0, height: 0 };
      this.ready = false;
      this.texture = link.gpu.createTexture(width, height);
      this.textureSize = { width, height };
    }
    this.copying = { ...held, source: link.gpu.beginCopy(held.frame.handle, this.texture, link.query) };
  }

  // 按条件显示或隐藏：纹理为本次截图的画面、允许显示且内容非空时显示；操作失败时下一帧重试
  private sync(): void {
    const { link } = this;
    if (!link) return;
    const want = this.ready && this.allowed && this.blocks.length > 0;
    if (want === this.shown) return;
    if (want ? link.vr.show(link.overlay) : link.vr.hide(link.overlay)) this.shown = want;
  }

  // 启动或停止译文页绘制；状态未变化时不发送通知
  private paint(on: boolean): void {
    if (!this.feed || this.painting === on) return;
    this.painting = on;
    this.feed.setPainting(on);
  }
}
