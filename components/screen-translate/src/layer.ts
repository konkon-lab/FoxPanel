// 译文的悬浮层：覆盖原文，固定在空间中或附着于头显，画面来自译文页(本组件的画布页面，由 VR 运行时直接贴到悬浮层上)。
// 将待绘制的内容发送给译文页；译文页回执「该版本已按此宽高绘制完成」。页面仅在画面变化时出帧，包含该版本内容的帧可能早于回执到达，
// 因此收到回执时请求页面重画一帧(CanvasFeed.repaint)；运行时报出纹理里已是这次请求的画面时悬浮层才显示，页面随即停止绘制，
// 下次发送内容时恢复。页面宽高以回执为准，不等待宿主上报尺寸。
// 打开着译文页时悬浮层待命(不显示时运行时也照常复制页面的帧)。译文页在每次连接 SteamVR 后首次截图时打开，断开时关闭(销毁页面)、
// 撤掉悬浮层；页面无法打开或被宿主回收时释放把手(悬浮层留着最后的画面)，下次截图时重新打开。

import type { CanvasFeed, LogLevel, XrLayer, XrLayerState, XrPlace } from '@konkon-lab/foxpanel-sdk';
import type { Mat34 } from '../../_shared/mat.ts';
import type { Block, Sheet } from './blocks.ts';
import type { Drawn } from './channels.ts';
import { inView, type Placement } from './frame.ts';
import type { Display } from './settings.ts';

export const RESULT_SORT = 5;     // 译文的排序：画在面板上面、角标下面
export const SHEET_FPS = 10;      // 译文页的帧率上限
export const ACK_MS = 3000;       // 内容发送后超过此时长(毫秒)仍未收到匹配的回执时，记录一行错误并停止绘制
export const FRAME_MS = 2000;     // 请求重画后超过此时长(毫秒)运行时仍未报出这次请求的画面时，记录一行错误并停止绘制
export const SIZE_SLACK = 4;      // 回执中页面宽、高与请求值之差均不超过此像素数时视为匹配(屏幕缩放非整数倍时宿主会将离屏窗口调整几个像素)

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

// 最近一版内容的进度。by 为该阶段的截止时间(毫秒)；超时后为 null，迟到的回执和画面仍接受
type Phase =
  | { at: 'idle' }                                                 // 没有等待中的内容：尚未发送，或画面已在纹理里
  | { at: 'drawing'; by: number | null; stray: Drawn | null }      // 等待译文页回执；stray 为最近一个版本相符、宽高不符的回执(写进日志用)
  | { at: 'copying'; by: number | null; request: number };         // 等待重画的一帧进入纹理；request 为重画请求的编号

const IDLE: Phase = { at: 'idle' };

export class Layer {
  private readonly deps: LayerDeps;
  private feed: CanvasFeed | null = null;
  private size: Size | null = null;          // 译文页的宽高(CSS 像素)；还没开过时为 null
  private place: XrPlace | null = null;      // 悬浮层的位置；这次连接里还没截过图时为 null
  private meters = 0;                        // 悬浮层的宽度(米)
  private rev = 0;                           // 发给译文页的最近一版
  private blocks: Block[] = [];              // 该版本的内容
  private phase: Phase = IDLE;               // 该版本的进度
  private ready = false;                     // 纹理上是这次截图的画面；后续版本等待期间保持，继续显示原有画面
  private allowed = true;                    // 允许显示(取景期间不允许)
  private shown = false;                     // 期望状态里显示着
  private painting = false;                  // 译文页正在绘制
  private written = '';                      // 写过的期望状态(比较用)

  constructor(deps: LayerDeps) {
    this.deps = deps;
  }

  // 与 SteamVR 断开、或一帧出错后从头开始时调用：关闭译文页，撤销悬浮层
  detach(): void {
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
    this.phase = IDLE;
    this.publish();
  }

  // 悬浮层显示且译文页已打开：此时发送的内容可见。页面被宿主回收后悬浮层仅保留最后的画面、无法更新，不计入
  get live(): boolean {
    return this.shown && this.feed !== null;
  }

  // 新一次截图的译文位于 quad，页面尺寸为 size；悬浮层保持隐藏，待本次内容绘制完成后显示。
  // 设置为跟随视线时悬浮层附着于头显、位于视野正中，与头显的距离根据 quad 和取图时的头显姿态 quad.head 计算
  open(quad: Placement & { head: Mat34 }, size: Size): void {
    this.ready = false;
    this.place = this.deps.display().pin === 'head' ? { device: 'head', mat: inView(quad.head, quad.pose) } : { space: 'standing', mat: quad.pose };
    this.meters = quad.meters;
    this.size = size;
    if (this.feed) this.feed.resize(size.width, size.height);
    else this.feed = this.join(this.deps.open(size));
    this.publish();
  }

  // 按给定的块绘制译文页；译文页没有打开时不做
  draw(blocks: Block[]): void {
    if (this.feed) this.put(blocks);
  }

  // 设置是否允许显示
  show(on: boolean): void {
    this.allowed = on;
    this.publish();
  }

  // 隐藏悬浮层并清空页面
  clear(): void {
    this.ready = false;
    if (this.feed) this.put([]);
    else this.blocks = [];
    this.publish();
  }

  // 把最近一版内容发给译文页，令其绘制，等待这一版的回执；译文页没有打开时不做。译文页(重新)加载完成时也调用
  send(): void {
    if (!this.feed || !this.size) return;
    this.phase = { at: 'drawing', by: this.deps.now() + ACK_MS, stray: null };
    this.paint(true);
    this.deps.send({ rev: this.rev, ...this.size, backdrop: this.deps.display().backdrop, blocks: this.blocks });
  }

  // 译文页的回执：仅在等待时接受最近一版且宽高匹配的回执，收到后请求页面重画一帧
  drawn(ack: Drawn): void {
    const { size, feed, phase } = this;
    if (!feed || !size || phase.at !== 'drawing' || ack.rev !== this.rev) return;
    if (Math.abs(ack.width - size.width) > SIZE_SLACK || Math.abs(ack.height - size.height) > SIZE_SLACK) {
      phase.stray = ack;
      return;
    }
    this.paint(true);
    this.phase = { at: 'copying', by: this.deps.now() + FRAME_MS, request: feed.repaint() };
  }

  // 每帧调用一次：纹理里已是重画请求的画面时显示并停止绘制；等待超时时记录一行错误并停止绘制
  tick(): void {
    const now = this.deps.now();
    if (this.phase.at === 'copying' && (this.deps.state()?.repaint ?? 0) >= this.phase.request) {
      this.ready = true;
      this.phase = IDLE;
      this.paint(false);
    }
    this.publish();
    const { phase } = this;
    if (phase.at === 'idle' || phase.by === null) return;
    // 页面加载期间不计时
    if (phase.at === 'drawing' && this.feed?.state === 'loading') phase.by = now + ACK_MS;
    if (now < phase.by) return;
    phase.by = null;
    this.deps.log(this.overdue(phase), 'error');
    this.paint(false);
  }

  // 等待超时的说明
  private overdue(phase: Exclude<Phase, { at: 'idle' }>): string {
    if (phase.at === 'copying') return `the translation page drew revision ${this.rev} but no frame of it reached the layer in ${FRAME_MS} ms`;
    const { size } = this;
    const got = phase.stray ? `, it drew at ${phase.stray.width}x${phase.stray.height}` : '';
    return `the translation page did not draw revision ${this.rev} at ${size?.width}x${size?.height} in ${ACK_MS} ms${got}`;
  }

  // 发一版新的内容
  private put(blocks: Block[]): void {
    // 页面为空时纹理上无需保留的画面：待本版绘制完成后再显示
    if (!this.blocks.length) this.ready = false;
    this.rev++;
    this.blocks = blocks;
    this.send();
  }

  // 关联译文页(打开后即在绘制)；页面无法打开(failed)或被宿主回收(gone)时记录一行日志并释放句柄，下次截图时重新打开
  private join(feed: CanvasFeed): CanvasFeed {
    feed.onState((state, detail) => {
      if (this.feed !== feed || (state !== 'failed' && state !== 'gone')) return;
      if (state === 'failed') this.deps.log(`the translation page cannot open: ${detail ?? 'unknown'}`, 'error');
      else this.deps.log(`the translation page is gone: ${detail ?? 'unknown'}`, 'warn');
      this.close();
    });
    this.painting = true;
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
