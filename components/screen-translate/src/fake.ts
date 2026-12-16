// 不碰原生库的 SnapVr、SnapGpu 和连接方式：公共部分在 _shared/openvr/fake.ts，这里加眼睛的视锥和图像、一维模拟动作、动作来自哪个按键；
// 这些值和连接时的出错由外部指定。

import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Box } from '../../_shared/d3d/device.ts';
import type { ActiveSet, Handle } from '../../_shared/openvr/api.ts';
import type { AppOptions } from '../../_shared/openvr/app.ts';
import type { EyeFrustum } from '../../_shared/openvr/eye.ts';
import { FakeFrameGpu, FakeOverlayVr, type Call } from '../../_shared/openvr/fake.ts';
import { IDENTITY, type Mat34 } from '../../_shared/openvr/mat.ts';
import { EYE_LEFT, EYE_RIGHT, RGBA_BYTES, type Eye } from '../../_shared/openvr/structs.ts';
import type { EyeImage, SnapBackend, SnapGpu, SnapLink, SnapVr } from './api.ts';

const GRIP_KEY = 900;           // 握把这个按键的句柄

export class FakeSnapVr extends FakeOverlayVr<SnapVr> implements SnapVr {
  // 两只眼睛的视锥和相对头显的变换
  readonly frustums: Record<Eye, EyeFrustum> = {
    [EYE_LEFT]: { left: -1, right: 1, top: -1, bottom: 1 },
    [EYE_RIGHT]: { left: -1, right: 1, top: -1, bottom: 1 },
  };
  readonly heads: Record<Eye, Mat34> = { [EYE_LEFT]: IDENTITY, [EYE_RIGHT]: IDENTITY };

  private readonly pulls = new Map<string, number>();     // 「动作名 输入源名」→ 模拟动作的值；不存在的表示未绑定按键
  private axes = new Map<string, number>();               // 最近一次 activate 时各模拟动作的值
  private readonly bound = new Map<string, Handle | null>();   // 「动作名 输入源名」→ 绑定该动作的按键；不存在的为 GRIP_KEY

  // ---------- 外部指定的输入 ----------

  // 模拟动作 action 在输入源 source 上的值(都写路径)，null = 这只手上没有绑着它的按键；下一次 activate 起生效
  pull(action: string, source: string, value: number | null): void {
    const key = `${action} ${source}`;
    if (value === null) this.pulls.delete(key);
    else this.pulls.set(key, value);
  }

  // 动作 action 在输入源 source 上绑定的按键(origin 返回的句柄，均写路径)；null = 未知。未指定的均视为绑定在同一按键(GRIP_KEY)上
  bind(action: string, source: string, key: Handle | null): void {
    this.bound.set(`${action} ${source}`, key);
  }

  // ---------- SnapVr ----------

  frustum(eye: Eye): EyeFrustum {
    this.note('frustum', eye);
    return { ...this.frustums[eye] };
  }

  eyeToHead(eye: Eye): Mat34 {
    this.note('eyeToHead', eye);
    return this.heads[eye];
  }

  override activate(...sets: readonly ActiveSet[]): void {
    super.activate(...sets);
    this.axes = new Map(this.pulls);
  }

  axis(action: Handle, source: Handle): number | null {
    this.note('axis', action, source);
    return this.axes.get(this.keyOf(action, source)) ?? null;
  }

  origin(kind: 'digital' | 'analog', action: Handle, source: Handle): Handle | null {
    this.note('origin', kind, action, source);
    const key = this.bound.get(this.keyOf(action, source));
    return key === undefined ? GRIP_KEY : key;
  }
}

// 假的显卡设备丢了时抛出的错误
export class FakeLost extends Error {}

// 获取的一张眼睛图像：所属眼睛、由其发起的各次读回区域、是否已释放
export interface FakeEyeImage {
  eye: Eye;
  reads: Box[];
  closed: boolean;
}

// 一次读回的令牌
interface FakeRead {
  image: FakeEyeImage;
  bitmap: Bitmap;
}

// 测试里的眼睛图像：width × height，像素 (x, y) 的红是 x 的低 8 位、绿是 y 的低 8 位、蓝是 0、不透明
export function testImage(width: number, height: number): Bitmap {
  const rgba = new Uint8Array(width * height * RGBA_BYTES);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set([x & 0xff, y & 0xff, 0, 0xff], (y * width + x) * RGBA_BYTES);
  }
  return { width, height, rgba };
}

export class FakeSnapGpu extends FakeFrameGpu<SnapGpu> implements SnapGpu {
  eye: Bitmap = testImage(200, 200);       // 两只眼睛的图像
  closedEyes: readonly Eye[] = [];         // 始终无法提供图像的眼睛
  unready = 0;                             // 此后若干次 openEye 不返回图像
  isLost = false;                          // 为真时模拟设备丢失：获取图像、创建对象、复制、读回、查询进度均抛出 FakeLost
  onRead: (eye: Eye) => void = () => {};   // 每次提交读回之前调用；在此更换图像可模拟画面在两次读回之间更新
  readonly images: FakeEyeImage[] = [];    // 获取过的全部眼睛图像(含已释放的)，按获取顺序

  protected override missing(): Error | null {
    return this.isLost ? new FakeLost('显卡设备丢了') : null;
  }

  openEye(eye: Eye): EyeImage | null {
    this.note('openEye', eye);
    this.working();
    if (this.closedEyes.includes(eye)) return null;
    if (this.unready > 0) {
      this.unready--;
      return null;
    }
    const { width: fullWidth, height: fullHeight } = this.eye;
    const image: FakeEyeImage = { eye, reads: [], closed: false };
    this.images.push(image);
    return {
      width: fullWidth,
      height: fullHeight,
      begin: (box: Box): unknown => {
        this.working();
        this.onRead(eye);
        const source = this.eye;
        if (image.closed) throw new Error('眼睛图像已释放');
        const { left, top, right, bottom } = box;
        const inside = [left, top, right, bottom].every(Number.isInteger) && left >= 0 && top >= 0 && right > left && bottom > top && right <= source.width && bottom <= source.height;
        if (!inside) throw new Error(`区域 ${left},${top}–${right},${bottom} 不在 ${source.width}×${source.height} 的纹理里`);
        image.reads.push(box);
        const width = right - left;
        const rgba = new Uint8Array(width * (bottom - top) * RGBA_BYTES);
        for (let y = top; y < bottom; y++) {
          rgba.set(source.rgba.subarray((y * source.width + left) * RGBA_BYTES, (y * source.width + right) * RGBA_BYTES), (y - top) * width * RGBA_BYTES);
        }
        const read: FakeRead = { image, bitmap: { width, height: bottom - top, rgba } };
        return read;
      },
      close: (): void => {
        if (image.closed) throw new Error('眼睛图像被重复释放');
        image.closed = true;
      },
    };
  }

  // busy 为真时读回同样一直没完成
  poll(token: unknown): Bitmap | null {
    this.note('poll', token);
    this.working();
    const read = token as FakeRead;
    if (read.image.closed) throw new Error('眼睛图像已释放');
    return this.busy ? null : read.bitmap;
  }

  lost(error: unknown): boolean {
    return error instanceof FakeLost;
  }
}

// 假的连接方式：每次连接各建一个 FakeSnapVr 和 FakeSnapGpu，调用记在同一个数组里
export class FakeSnapBackend implements SnapBackend {
  up = true;                                // SteamVR 在不在运行
  probes = 0;                               // running 的调用次数
  connectError: string | null = null;       // 连接时抛出的错误
  hz = 90;                                  // 新连接的头显刷新率(Hz)
  // 每次连接时对新建的假对象多做的设置
  prepare: (vr: FakeSnapVr, gpu: FakeSnapGpu) => void = () => {};
  readonly calls: Call[] = [];              // 各次连接的调用，按发生的次序
  readonly options: AppOptions[] = [];      // 各次连接的选项(含连接失败的)
  readonly links: { vr: FakeSnapVr; gpu: FakeSnapGpu }[] = [];   // 连上的各次连接

  running(): boolean {
    this.probes++;
    return this.up;
  }

  connect(options: AppOptions): SnapLink {
    this.options.push(options);
    if (this.connectError !== null) throw new Error(this.connectError);
    const link = { vr: new FakeSnapVr(this.calls), gpu: new FakeSnapGpu(this.calls) };
    link.vr.hz = this.hz;
    this.prepare(link.vr, link.gpu);
    this.links.push(link);
    return link;
  }
}
