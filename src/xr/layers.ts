// 悬浮窗口和它们的内容来源。
// 来源有两种：页面的帧(面板页面、画布页面；主线程交来共享纹理的句柄，复制到常驻纹理)和组件上传的图像(像素直接交给 SteamVR)。
// 一个页面一张常驻纹理，引用它的几个悬浮窗口都贴这一张(各自可以只显示一块)。只留最新一帧，同一帧隔 SETTLE_MS 再复制一次，
// 复制完把帧还给主线程，并报出它属于哪次重画请求；没有显示着或待命的悬浮窗口引用一个页面时，它的帧来了就还；页面没了(gone)时手里的帧都还。
// 线程收尾时不逐帧还，主线程在线程退出后统一释放。
// 每个组件的悬浮窗口按它的期望状态建、改、拆：位置、宽度、上下次序、显示范围、显示和隐藏变了才告诉 SteamVR。

import { createHash } from 'node:crypto';
import type { Gpu, Handle, Vr } from './backend.ts';
import type { Image } from './clients.ts';
import type { Log } from './log.ts';
import type { XrDevice, XrLayer, XrLayerState } from '../shared/public/xr.ts';
import { errorText } from '../shared/util.ts';
import type { Mat34 } from '../shared/xr-mat.ts';
import type { Spaces } from './spaces.ts';

export const SETTLE_MS = 30;          // 同一帧复制第二次前等的时间(毫秒)
const KEY_BYTES = 100;                // 悬浮窗口的键最多这么多字节(UTF-8；SteamVR 的上限是 128)
const KEY_HASH = 8;                   // 键太长时截断，末尾换成完整键的 sha256 的前这么多位
const NAME_CHARS = 64;                // 悬浮窗口的名字最多这么多字符

// 悬浮窗口在 SteamVR 里的键：应用键:组件 id:组件给的键；超过 KEY_BYTES 字节时截断(不切开一个字)，末尾接完整键的哈希
export function overlayKey(appKey: string, component: string, key: string): string {
  const full = `${appKey}:${component}:${key}`;
  const bytes = Buffer.from(full, 'utf8');
  if (bytes.length <= KEY_BYTES) return full;
  let end = KEY_BYTES - KEY_HASH;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;   // 退到一个字的开头
  return bytes.subarray(0, end).toString('utf8') + createHash('sha256').update(full).digest('hex').slice(0, KEY_HASH);
}

// 页面 id：面板页面是面板 id，画布页面是「组件 id/入口路径」
export function pageId(component: string, layer: XrLayer): string | null {
  const s = layer.source;
  if ('panel' in s) return s.panel;
  if ('canvas' in s) return `${component}/${s.canvas}`;
  return null;
}

// 主线程交来的一帧
export interface PageFrame {
  seq: number;
  handle: bigint;
  width: number;
  height: number;
  repaint: number;                        // 主线程交出这一帧时最近一次重画请求的编号，没有时为 0
}

// 一个页面的帧和它的常驻纹理
export class PageFeed {
  readonly id: string;
  readonly component: string;             // 要它的组件
  active = false;                         // 有显示着或待命的悬浮窗口引用它(上一帧算的)
  fresh = false;                          // 这一帧纹理里有了还没贴出去的画面
  private readonly giveBack: (seq: number) => void;
  private gpu: Gpu | null = null;
  private latest: PageFrame | null = null;
  private current: { frame: PageFrame; again: boolean; at: number } | null = null;   // 复制着或复制过的一帧：again = 还要再复制一次，at = 上一次复制完的时间
  private copying: unknown = null;
  private query: unknown = null;
  texture: unknown = null;
  width = 0;                              // 常驻纹理的像素
  height = 0;
  private filled = false;
  private shown = { width: 0, height: 0 }; // 最近复制完的一帧的像素(还没复制完过时为 0)
  repaint = 0;                            // 最近复制满两次的一帧属于哪次重画请求；没有请求过、页面销毁、断开后为 0

  constructor(id: string, component: string, giveBack: (seq: number) => void) {
    this.id = id;
    this.component = component;
    this.giveBack = giveBack;
  }

  // 纹理里的画面的像素：一帧复制完之后才有，之前为 0
  get size(): { width: number; height: number } {
    return this.shown;
  }

  // 连上：在这个设备上复制
  attach(gpu: Gpu): void {
    this.gpu = gpu;
  }

  // 断开：释放纹理(设备随后释放)。手里的帧只丢弃、不还：线程收尾时由主线程在线程退出后统一释放，其他情形先调 returnFrames
  detach(): void {
    this.latest = null;
    this.current = null;
    const { gpu } = this;
    this.gpu = null;
    if (gpu) {
      try {
        gpu.release(this.copying);
        gpu.release(this.texture);
        gpu.release(this.query);
      } catch { /* 设备已丢失 */ }
    }
    this.copying = null;
    this.texture = null;
    this.query = null;
    this.width = 0;
    this.height = 0;
    this.filled = false;
    this.fresh = false;
    this.shown = { width: 0, height: 0 };
    this.repaint = 0;
  }

  // 来了一帧：没连上或没人看时立刻还；否则只留最新的
  hold(frame: PageFrame): void {
    if (!this.gpu || !this.active) return this.giveBack(frame.seq);
    if (this.latest) this.giveBack(this.latest.seq);
    this.latest = frame;
  }

  // 页面没了：手里的帧都还掉(正在复制的那一帧复制完就还，不再复制第二次)，它的重画请求作废；之后同一个 id 来的帧当成新的一页
  gone(): void {
    if (this.latest) this.giveBack(this.latest.seq);
    this.latest = null;
    this.repaint = 0;
    if (this.current && this.copying) {
      this.current.again = false;
      this.current.frame.repaint = 0;
    } else this.dropCurrent();
  }

  // 每帧一次：完成进行中的复制，换上新的一帧。纹理里有了新画面时 fresh 为真
  step(now: number): void {
    const { gpu } = this;
    this.fresh = false;
    if (!gpu) return;
    if (this.copying) {
      if (!gpu.done(this.query)) return;
      gpu.release(this.copying);
      this.copying = null;
      this.filled = true;
      this.fresh = true;
      this.shown = { width: this.width, height: this.height };
      if (this.current) {
        this.current.at = now;
        if (!this.current.again) this.repaint = this.current.frame.repaint;
      }
    }
    if (!this.active) return this.returnFrames();
    // 新的重画请求的第一帧复制满两次后才换下一帧：连续出帧的页面也能报出这次请求
    const due = this.current !== null && this.current.again && this.current.frame.repaint > this.repaint;
    if (this.latest && !due) {
      this.dropCurrent();
      this.current = { frame: this.latest, again: true, at: 0 };
      this.latest = null;
      this.copy(gpu, this.current.frame);
    } else if (this.current && !this.current.again) {
      this.dropCurrent();
    } else if (this.current && now - this.current.at >= SETTLE_MS) {
      this.current.again = false;
      this.copy(gpu, this.current.frame);
    }
  }

  // 纹理里有完整的一帧、没在复制
  get ready(): boolean {
    return this.filled && this.texture !== null && !this.copying;
  }

  private copy(gpu: Gpu, frame: PageFrame): void {
    if (frame.width !== this.width || frame.height !== this.height) {
      gpu.release(this.texture);
      this.texture = null;
      this.width = 0;
      this.height = 0;
      this.filled = false;
      this.texture = gpu.createTexture(frame.width, frame.height);
      this.width = frame.width;
      this.height = frame.height;
    }
    this.query ??= gpu.createQuery();
    this.copying = gpu.beginCopy(frame.handle, this.texture, this.query);
  }

  private dropCurrent(): void {
    if (this.current) this.giveBack(this.current.frame.seq);
    this.current = null;
  }

  // 还掉手里全部的帧
  returnFrames(): void {
    this.dropCurrent();
    if (this.latest) this.giveBack(this.latest.seq);
    this.latest = null;
  }
}

// 一帧里悬浮窗口要的东西
export interface LayerFrame {
  vr: Vr;
  spaces: Spaces;
  devices: Readonly<Record<XrDevice, number>>;   // 设备序号；没有这个设备时为 -1
  feeds: ReadonlyMap<string, PageFeed>;
  images: ReadonlyMap<string, Image>;
  log: Log;
}

// 悬浮窗口已提交给 SteamVR 的状态。新建或找回时宽度、上下次序为 NaN，显示范围和旗标为 null，首次核对时逐项设置。
interface Overlay {
  handle: Handle;
  shown: boolean;
  width: number;
  sort: number;
  bounds: string | null;
  premultiplied: boolean | null;
  backside: boolean | null;
  placed: string;                          // 上次放它用的位置(比较用)
  content: unknown;                        // 上次贴的纹理或图像的版本
  failed: string;                          // 记过的贴图失败
}

const sameMat = (m: readonly number[]): string => m.join(',');

// 一个组件的悬浮窗口(一次连接里)
export class LayerSet {
  private readonly appKey: string;
  private readonly component: string;
  private readonly overlays = new Map<string, Overlay>();   // 组件给的键 → 悬浮窗口
  private readonly broken = new Set<string>();              // 建不出来的键(记过日志，期望状态变了再试)

  constructor(appKey: string, component: string) {
    this.appKey = appKey;
    this.component = component;
  }

  // 组件给的键对应的悬浮窗口
  handleOf(key: string): Handle | null {
    return this.overlays.get(key)?.handle ?? null;
  }

  // 期望状态变了：建不出来的键下一帧再试
  retry(): void {
    this.broken.clear();
  }

  // 按期望状态核对一遍；返回各层的情况
  apply(layers: readonly XrLayer[], f: LayerFrame): Record<string, XrLayerState> {
    const states: Record<string, XrLayerState> = {};
    const keep = new Set(layers.map(l => l.key));
    for (const [key, o] of this.overlays) {
      if (keep.has(key)) continue;
      this.overlays.delete(key);
      try { f.vr.destroy(o.handle); } catch { /* SteamVR 已退出 */ }
    }
    for (const layer of layers) {
      const o = this.overlay(layer, f);
      states[layer.key] = o ? this.sync(o, layer, f) : { width: 0, height: 0, span: layer.meters, shown: false, repaint: 0 };
    }
    return states;
  }

  // 键对应的悬浮窗口；还没有时建
  private overlay(layer: XrLayer, f: LayerFrame): Overlay | null {
    const had = this.overlays.get(layer.key);
    if (had) return had;
    if (this.broken.has(layer.key)) return null;
    try {
      const handle = f.vr.overlay(overlayKey(this.appKey, this.component, layer.key), (layer.name ?? layer.key).slice(0, NAME_CHARS));
      const o: Overlay = { handle, shown: false, width: Number.NaN, sort: Number.NaN, bounds: null, premultiplied: null, backside: null, placed: '', content: null, failed: '' };
      this.overlays.set(layer.key, o);
      return o;
    } catch (e) {
      this.broken.add(layer.key);
      f.log(this.component, `layer ${layer.key}: ${errorText(e)}`, 'warn');
      return null;
    }
  }

  // 一个悬浮窗口照期望状态改
  private sync(o: Overlay, layer: XrLayer, f: LayerFrame): XrLayerState {
    const { vr } = f;
    const id = pageId(this.component, layer);
    const feed = id === null ? null : f.feeds.get(id) ?? null;
    const image = 'image' in layer.source ? f.images.get(layer.source.image) ?? null : null;
    const size = feed ? feed.size : image ? { width: image.width, height: image.height } : { width: 0, height: 0 };
    const span = layer.fullWidth && size.width > 0 ? layer.meters * (size.width / layer.fullWidth) : layer.meters;
    if (span !== o.width) {
      vr.setWidth(o.handle, span);
      o.width = span;
    }
    const sort = layer.sort ?? 0;
    if (sort !== o.sort) {
      vr.setSortOrder(o.handle, sort);
      o.sort = sort;
    }
    const bounds = layer.bounds ? layer.bounds.join(',') : '';
    if (bounds !== o.bounds) {
      const [l, t, r, b] = layer.bounds ?? [0, 0, 1, 1];
      vr.setTextureBounds(o.handle, l, t, r, b);
      o.bounds = bounds;
    }
    const premultiplied = feed !== null;
    if (premultiplied !== o.premultiplied) {
      vr.setPremultiplied(o.handle, premultiplied);
      o.premultiplied = premultiplied;
    }
    const backside = layer.backside === true;
    if (backside !== o.backside) {
      const code = vr.setBackside(o.handle, backside);
      if (code !== 0) f.log(this.component, `layer ${layer.key} backside failed: ${code}`, 'warn');
      o.backside = backside;
    }
    const placed = this.place(o, layer, f);
    const want = layer.shown && placed;
    const justShown = want && !o.shown;
    if (want !== o.shown && (want ? vr.show(o.handle) : vr.hide(o.handle))) o.shown = want;
    if (feed?.ready && (feed.fresh || justShown || (layer.everyFrame === true && o.shown) || o.content !== feed.texture)) {
      this.paint(o, vr.setTexture(o.handle, feed.texture), f);
      o.content = feed.texture;
    } else if (image && o.content !== image.version) {
      this.paint(o, vr.setPixels(o.handle, image.rgba, image.width, image.height), f);
      o.content = image.version;
    }
    return { width: size.width, height: size.height, span, shown: o.shown, repaint: feed?.repaint ?? 0 };
  }

  // 贴图的错误码；不是 0 时记一行(同样的只记一次)
  private paint(o: Overlay, code: number, f: LayerFrame): void {
    const text = code === 0 ? '' : `layer texture failed: ${code}`;
    if (text && text !== o.failed) f.log(this.component, text, 'warn');
    o.failed = text;
  }

  // 放到期望的位置；放不了(没给位置、设备不在)时返回 false
  private place(o: Overlay, layer: XrLayer, f: LayerFrame): boolean {
    const p = layer.place;
    if (!p) return false;
    if ('space' in p) {
      const { origin, mat } = f.spaces.native(p.space, p.mat as Mat34);
      const at = `${origin}:${f.spaces.revision}:${sameMat(mat)}`;
      if (at !== o.placed) {
        f.vr.place(o.handle, origin, mat);
        o.placed = at;
      }
      return true;
    }
    const device = f.devices[p.device];
    if (device < 0) return false;
    const at = `device ${device}:${sameMat(p.mat)}`;
    if (at !== o.placed) {
      f.vr.placeOn(o.handle, device, p.mat as Mat34);
      o.placed = at;
    }
    return true;
  }

  // 引用页面 id 的悬浮窗口里有没有显示着或待命的
  static uses(component: string, layers: readonly XrLayer[], id: string): boolean {
    return layers.some(l => pageId(component, l) === id && ((l.shown && l.place !== null) || l.standby === true));
  }

  // 拆掉全部悬浮窗口
  dispose(vr: Vr): void {
    for (const o of this.overlays.values()) try { vr.destroy(o.handle); } catch { /* SteamVR 已退出 */ }
    this.overlays.clear();
    this.broken.clear();
  }
}
