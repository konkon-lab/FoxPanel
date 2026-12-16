// 一块面板的悬浮窗口：宿主离屏渲染该面板的页面，每帧传入共享纹理的句柄；复制到常驻纹理后提交给 SteamVR。
// 姿态、宽度、显示状态均记录于此，变化时才通知 SteamVR；不显示时不保留帧、不提交纹理。
// 宽度(米)说的是页面是清单里的宽度时的；页面修改自身宽高、纹理宽度变化时，实际宽度(span)等比变化，面板内容的显示尺寸保持不变。
// 纹理在每个显示帧提交一次，或(everyFrame 为假)仅在纹理内容变化、悬浮窗口刚显示时提交。
// 位置有两种：面板空间里的绝对位置，或附着于某设备(由 SteamVR 驱动移动，此处另行记录计算出的面板空间姿态)。
// 待命(standby)的悬浮窗口不显示时也照常接收帧并复制，画面变化时提交给 SteamVR：显示时即为最新画面。

import { createHash } from 'node:crypto';
import type { PanelFeed, PanelFrame } from '@konkon-lab/foxpanel-sdk';
import type { Handle } from '../../_shared/openvr/base.ts';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import type { Gpu, Vr } from './api.ts';

export const APP_KEY = 'yanuo.foxpanel';   // 和 resources/vr 里应用清单、三份绑定文件的 app_key 相同；也是悬浮窗口键的前缀

const SETTLE_MS = 30;    // 同一帧复制第二次前等的时间(毫秒)
const KEY_LIMIT = 100;   // 悬浮窗口的键最长这么多字符(SteamVR 的上限是 128)
const KEY_HASH = 8;      // 键太长时截断，末尾换成面板 id 的哈希的前这么多位(十六进制)

// 一块面板的悬浮窗口在 SteamVR 里的键
export function overlayKey(id: string): string {
  const key = `${APP_KEY}:panel.${id}`;
  if (key.length <= KEY_LIMIT) return key;
  return key.slice(0, KEY_LIMIT - KEY_HASH) + createHash('sha256').update(id).digest('hex').slice(0, KEY_HASH);
}

export interface SurfaceSpec {
  key: string;         // 悬浮窗口在 SteamVR 里的键
  name: string;        // 悬浮窗口的名字
  meters: number;      // 宽度(米)：页面是清单里的宽度时的
  fullWidth: number;   // 清单里的页面宽度对应的纹理宽度(像素)
  everyFrame: boolean; // 纹理每个显示帧都交给 SteamVR；为假时只在画面变了、悬浮窗口刚显示出来时交
  // 同一张纹理一并提交给这些悬浮窗口，并随本窗口同步显示和隐藏(创建、放置、宽度和显示范围由调用方管理)
  mirrors?: readonly Handle[];
}

const samePose = (a: Mat34, b: Mat34): boolean => a.every((v, i) => v === b[i]);

export class Surface {
  readonly handle: Handle;
  private readonly vr: Vr;
  private readonly gpu: Gpu;
  private readonly log: (text: string) => void;
  private feed: PanelFeed | null = null;      // 面板页面；不存在时不接收帧
  private readonly query: unknown;
  private texture: unknown = null;
  private texW = 0;                 // 常驻纹理的宽高(像素)
  private texH = 0;
  private drawnW = 0;               // 已提交给 SteamVR 的纹理宽度(像素)；尚未提交时为 0
  private filled = false;           // 纹理里已经有完整的一帧
  private fresh = false;            // 纹理里有还没交给 SteamVR 的内容
  private readonly everyFrame: boolean;
  private readonly mirrors: readonly Handle[];
  private latest: PanelFrame | null = null;   // 还没复制的最新一帧
  // 正在用的一帧：复制过几次、上一次复制完成的时间(ms)
  private current: { frame: PanelFrame; copies: number; at: number } | null = null;
  private copying: unknown = null;  // GPU 复制中的源纹理
  private shown = false;            // 悬浮窗口显示着
  private readonly lit = new Set<Handle>();   // SteamVR 已显示的悬浮窗口(自身和 mirrors 中的)
  private waiting = false;          // 待命：不显示时也接收帧、复制并提交纹理
  private width: number;            // 宽度(米)：页面是清单里的宽度时的
  private fullWidth: number;        // 清单里的页面宽度对应的纹理宽度(像素)
  private sent: number;             // 告诉过 SteamVR 的实际宽度(米)
  private placed: Mat34 | null = null;   // 在面板空间里的姿态；还没放过时为 null
  // 由 SteamVR 驱动时所附着的设备(设备序号)及相对变换；位置为绝对位置或尚未放置时为 null
  private riding: { device: number; relative: Mat34 } | null = null;

  // 创建悬浮窗口(初始隐藏)和进度查询并设置宽度；创建失败时抛出异常，并释放已创建的部分
  constructor(vr: Vr, gpu: Gpu, spec: SurfaceSpec, feed: PanelFeed | null, log: (text: string) => void) {
    this.vr = vr;
    this.gpu = gpu;
    this.log = log;
    this.width = spec.meters;
    this.fullWidth = spec.fullWidth;
    this.sent = spec.meters;
    this.everyFrame = spec.everyFrame;
    this.mirrors = spec.mirrors ?? [];
    this.handle = vr.overlay(spec.key, spec.name);
    try {
      this.query = gpu.createQuery();
      vr.setWidth(this.handle, spec.meters);
      for (const h of [this.handle, ...this.mirrors]) vr.setPremultiplied(h);
    } catch (e) {
      try { vr.destroy(this.handle); } catch { /* SteamVR 已退出 */ }
      throw e;
    }
    this.attach(feed);
  }

  // 更换页面(null = 无页面)：持有的帧归还给原页面，常驻纹理中的画面保留；被替换的页面此后传入的帧立即归还
  attach(feed: PanelFeed | null): void {
    this.returnFrames();
    this.feed = feed;
    if (!feed) return;
    feed.onFrame(f => {
      if (this.feed === feed && (this.shown || this.waiting)) return this.onFrame(f);
      this.close(f);
      feed.release(f.seq);
    });
    feed.onDrop(seq => { if (this.feed === feed) this.onDrop(seq); });
  }

  // 关闭一帧的句柄
  private close(f: PanelFrame): void {
    try { this.gpu.closeHandle(f.handle); } catch { /* 句柄已经无效 */ }
  }

  // 一帧使用完毕：关闭句柄，通知宿主可以释放
  private drop(f: PanelFrame): void {
    this.close(f);
    this.feed?.release(f.seq);
  }

  // 宿主已释放的帧：若仍持有则关闭其句柄，不再使用也不归还
  private onDrop(seq: number): void {
    if (this.latest?.seq === seq) {
      this.close(this.latest);
      this.latest = null;
    }
    if (this.current?.frame.seq === seq) {
      this.close(this.current.frame);
      this.current = null;
    }
  }

  // 只留最新一帧，等下一个显示帧复制
  private onFrame(f: PanelFrame): void {
    if (this.latest) this.drop(this.latest);
    this.latest = f;
  }

  // 提交一次复制：这一帧 → 常驻纹理(尺寸变了就重建纹理)
  private copy(frame: PanelFrame): void {
    const { width, height } = frame;
    if (width !== this.texW || height !== this.texH) {
      this.log(`纹理 ${width}×${height}`);
      // 新纹理创建失败时不保留已释放的指针及其尺寸：于下一帧重新创建
      this.gpu.release(this.texture);
      this.texture = null;
      this.texW = 0;
      this.texH = 0;
      this.filled = false;
      this.texture = this.gpu.createTexture(width, height);
      this.texW = width;
      this.texH = height;
    }
    this.copying = this.gpu.beginCopy(frame.handle, this.texture, this.query);
  }

  // 释放正在使用的帧
  private dropCurrent(): void {
    if (this.current) this.drop(this.current.frame);
    this.current = null;
  }

  // 将持有的帧(正在使用的和待处理的)全部归还给页面
  private returnFrames(): void {
    this.dropCurrent();
    if (this.latest) this.drop(this.latest);
    this.latest = null;
  }

  // 每个显示帧调用：上一次复制完成后更换新帧，将纹理提交给 SteamVR；不显示时仅完成进行中的复制，
  // 待命时照常更换帧，纹理仅在画面变化时提交。
  // 新帧到达时 Chromium 可能还没画完，所以同一帧隔 SETTLE_MS 复制第二次，否则静止的画面会停在旧内容上
  submit(): void {
    if (this.copying) {
      if (!this.gpu.done(this.query)) return;
      this.gpu.release(this.copying);
      this.copying = null;
      this.filled = true;
      this.fresh = true;
      if (this.current) this.current.at = performance.now();
    }
    if (!this.shown && !this.waiting) return;
    try {
      if (this.latest) {
        this.dropCurrent();
        this.current = { frame: this.latest, copies: 1, at: 0 };
        this.latest = null;
        this.copy(this.current.frame);
      } else if (this.current?.copies === 1 && performance.now() - this.current.at >= SETTLE_MS) {
        this.current.copies = 2;
        this.copy(this.current.frame);
      } else if (this.current && this.current.copies >= 2) {
        this.dropCurrent();
      }
    } catch (e) {
      this.dropCurrent();
      throw e;
    }
    if (!this.filled || !this.texture || this.copying || !((this.everyFrame && this.shown) || this.fresh)) return;
    this.drawnW = this.texW;
    this.syncSpan();
    this.vr.setTexture(this.handle, this.texture);
    for (const h of this.mirrors) this.vr.setTexture(h, this.texture);
    this.fresh = false;
  }

  get visible(): boolean {
    return this.shown;
  }

  // 显示或隐藏，含同一纹理的其余悬浮窗口；仅操作尚未处于该状态的窗口，失败的下次重试。全部显示后才视为已显示，
  // 全部隐藏后才视为已隐藏。隐藏时将持有的帧归还给页面，待命时保留
  setShown(on: boolean): void {
    for (const h of [this.handle, ...this.mirrors]) {
      if (this.lit.has(h) === on || !(on ? this.vr.show(h) : this.vr.hide(h))) continue;
      if (on) this.lit.add(h);
      else this.lit.delete(h);
    }
    if (this.shown === on || this.lit.size !== (on ? this.mirrors.length + 1 : 0)) return;
    this.shown = on;
    if (on) this.fresh = true;
    else if (!this.waiting) this.returnFrames();
  }

  // 是否处于待命状态
  get standby(): boolean {
    return this.waiting;
  }

  // 设置是否待命；既不待命也未显示时将持有的帧归还给页面
  setStandby(on: boolean): void {
    if (this.waiting === on) return;
    this.waiting = on;
    if (!on && !this.shown) this.returnFrames();
  }

  // 面板空间中的姿态；尚未放置时为 null
  get pose(): Mat34 | null {
    return this.placed;
  }

  // 放置于面板空间中的 m；与上次传给 SteamVR 的绝对位置相同时不再设置
  setPose(m: Mat34): void {
    if (!this.riding && this.placed && samePose(this.placed, m)) return;
    this.vr.place(this.handle, m);
    this.placed = m;
    this.riding = null;
  }

  // 附着于设备：relative 为相对设备 device 的变换，world 为当前计算出的面板空间姿态(供求交、圆点使用)。
  // native 为真时由 SteamVR 驱动，设备或相对变换变化时才更新；为假时每次将 world 设为绝对位置
  setRiding(device: number, relative: Mat34, world: Mat34, native: boolean): void {
    if (!native) return this.setPose(world);
    if (!this.riding || this.riding.device !== device || !samePose(this.riding.relative, relative)) {
      this.vr.placeOn(this.handle, device, relative);
      this.riding = { device, relative };
    }
    this.placed = world;
  }

  // 宽度(米)：页面是清单里的宽度时的
  get meters(): number {
    return this.width;
  }

  setMeters(m: number): void {
    this.width = m;
    this.syncSpan();
  }

  // 清单里的页面宽度对应的纹理宽度(像素)
  setFullWidth(pixels: number): void {
    this.fullWidth = pixels;
    this.syncSpan();
  }

  // 实际宽度(米)：宽度乘「交给 SteamVR 的纹理的宽 ÷ 清单的纹理宽」；尚未提交纹理时采用页面上报的宽度，均无时即为设定宽度
  get span(): number {
    const pixels = this.drawnW || (this.feed?.width ?? 0);
    return pixels > 0 && this.fullWidth > 0 ? this.width * (pixels / this.fullWidth) : this.width;
  }

  // 实际宽度变了才告诉 SteamVR
  private syncSpan(): void {
    const span = this.span;
    if (span === this.sent) return;
    this.vr.setWidth(this.handle, span);
    this.sent = span;
  }

  // 纹理的像素尺寸：取常驻纹理的尺寸，尚无纹理时采用页面上报的尺寸；均无时为 0
  get size(): { width: number; height: number } {
    return { width: this.texW || (this.feed?.width ?? 0), height: this.texH || (this.feed?.height ?? 0) };
  }

  // 释放全部资源；解除页面(归还持有的帧)，此后该页面传入的帧立即归还
  dispose(): void {
    this.attach(null);
    this.shown = false;
    this.waiting = false;
    try { this.vr.destroy(this.handle); } catch { /* SteamVR 已退出 */ }
    this.gpu.release(this.texture);
    this.texture = null;
    this.gpu.release(this.copying);
    this.copying = null;
    this.gpu.release(this.query);
  }
}
