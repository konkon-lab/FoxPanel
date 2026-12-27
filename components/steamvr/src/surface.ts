// 一块面板的悬浮层：组件这边只记期望状态(悬浮层表里的一层)，画面由运行时直接贴(来源是面板页面)。
// 宽度(米)说的是页面是清单里的宽度时的；页面修改自身宽高、纹理宽度变化时，实际宽度(span)等比变化，面板内容的显示尺寸保持不变。
// 纹理的像素取运行时报来的这一层的情况，还没有时取页面报的大小。
// 位置有两种：面板空间里的绝对位置，或附着于某设备(由运行时每帧贴在设备上，此处另行记录计算出的面板空间姿态)。
// 待命(standby)的层不显示时运行时也照常复制页面的帧：显示时即为最新画面。

import type { PanelFeed, PanelInfo, XrDevice, XrSource } from '@konkon-lab/foxpanel-sdk';
import type { Mat34 } from '../../_shared/mat.ts';
import type { Layers } from './xr.ts';

// 一块面板的悬浮层在本组件里的键(运行时加上应用键和组件 id)
export const panelKey = (id: string): string => `panel.${id}`;

// 清单里的页面宽度对应的纹理宽度(像素)：和宿主报页面尺寸时的算法一样
export const fullWidthOf = (info: PanelInfo): number => Math.round(info.width * info.scale);

export interface SurfaceSpec {
  key: string;                   // 悬浮层的键
  name: string;                  // 给人看的名字
  source: XrSource;
  meters: number;                // 宽度(米)：页面是清单里的宽度时的
  fullWidth: number;             // 清单里的页面宽度对应的纹理宽度(像素)
  everyFrame: boolean;           // 纹理每个显示帧都交给 SteamVR；为假时只在画面变了、刚显示出来时交
  backside?: boolean;            // 是否显示 SteamVR 原生背板
  bounds?: readonly [number, number, number, number];   // 只显示纹理里的一块(0–1，顶部为 0)
  sort?: number;                 // 上下次序，大的画在上面
}

export class Surface {
  readonly key: string;
  private readonly layers: Layers;
  private feed: PanelFeed | null;
  private width: number;                 // 宽度(米)：页面是清单里的宽度时的
  private fullWidth: number;             // 清单里的页面宽度对应的纹理宽度(像素)
  private placed: Mat34 | null = null;   // 在面板空间里的姿态；还没放过时为 null

  // 在悬浮层表里加一层(隐藏、还没放)
  constructor(layers: Layers, spec: SurfaceSpec, feed: PanelFeed | null) {
    this.key = spec.key;
    this.layers = layers;
    this.feed = feed;
    this.width = spec.meters;
    this.fullWidth = spec.fullWidth;
    layers.put({
      key: spec.key, name: spec.name, source: spec.source, place: null, meters: spec.meters, fullWidth: spec.fullWidth, shown: false, everyFrame: spec.everyFrame,
      backside: spec.backside === true,
      ...(spec.bounds ? { bounds: spec.bounds } : {}), ...(spec.sort !== undefined ? { sort: spec.sort } : {}),
    });
  }

  // 换页面(null = 无页面)：只用来取页面报的大小
  attach(feed: PanelFeed | null): void {
    this.feed = feed;
  }

  // 显示着(期望的)
  get visible(): boolean {
    return this.layers.get(this.key)?.shown === true;
  }

  setShown(on: boolean): void {
    this.layers.patch(this.key, { shown: on });
  }

  // 是否待命
  get standby(): boolean {
    return this.layers.get(this.key)?.standby === true;
  }

  setStandby(on: boolean): void {
    this.layers.patch(this.key, { standby: on });
  }

  // 面板空间中的姿态；尚未放置时为 null
  get pose(): Mat34 | null {
    return this.placed;
  }

  // 放在面板空间中的 m
  setPose(m: Mat34): void {
    this.layers.patch(this.key, { place: { space: this.layers.space, mat: m } });
    this.placed = m;
  }

  // 附着于设备：relative 为相对设备 device 的变换，world 为当前计算出的面板空间姿态(供求交、圆点使用)。
  // native 为真时由运行时贴在设备上；为假时每次把 world 设为绝对位置
  setRiding(device: XrDevice, relative: Mat34, world: Mat34, native: boolean): void {
    if (!native) return this.setPose(world);
    this.layers.patch(this.key, { place: { device, mat: relative } });
    this.placed = world;
  }

  // 宽度(米)：页面是清单里的宽度时的
  get meters(): number {
    return this.width;
  }

  setMeters(m: number): void {
    this.width = m;
    this.layers.patch(this.key, { meters: m });
  }

  // 清单里的页面宽度对应的纹理宽度(像素)
  setFullWidth(pixels: number): void {
    this.fullWidth = pixels;
    this.layers.patch(this.key, { fullWidth: pixels });
  }

  // 实际宽度(米)：宽度乘「纹理的宽 ÷ 清单的纹理宽」(和运行时的算法一样)；纹理和页面都没报大小时即为设定宽度
  get span(): number {
    const pixels = this.size.width;
    return pixels > 0 ? this.width * (pixels / this.fullWidth) : this.width;
  }

  // 纹理的像素尺寸：取运行时报的，还没有时用页面报的；均无时为 0
  get size(): { width: number; height: number } {
    const state = this.layers.state(this.key);
    return { width: state?.width || (this.feed?.width ?? 0), height: state?.height || (this.feed?.height ?? 0) };
  }

  // 从悬浮层表里拿掉
  dispose(): void {
    this.layers.remove(this.key);
    this.feed = null;
  }
}
