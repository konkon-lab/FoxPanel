// 一次取图的流程(不依赖原生库)：获取截图所用眼睛的图像 → 以获取图像那一帧的头显姿态和图像实际宽高计算取景矩形所占区域 →
// 提交读回 → 逐帧检查读回是否完成，READ_MS 内未完成视为取图失败。SteamVR 刚启动时可能无法提供图像，间隔 GRAB_RETRY_MS 重试，最多 GRAB_TRIES 次。
// 每帧调用一次 step，各步骤均不阻塞。

import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Box } from '../../_shared/d3d/device.ts';
import type { Eye } from '../../_shared/openvr/structs.ts';
import { errorText } from '../../_shared/util.ts';
import type { EyeImage, SnapGpu } from './api.ts';
import { cropBox, type EyeView, type Rect } from './frame.ts';

export const GRAB_RETRY_MS = 200;   // 无法获取眼睛图像时的重试间隔(毫秒)
export const GRAB_TRIES = 10;       // 获取眼睛图像的最大尝试次数
export const READ_MS = 2000;        // 读回提交后超过此时长(毫秒)仍未完成视为取图失败

// 获取的图像：bitmap 为眼睛图像中 box 区域的像素，view 为获取图像那一帧该眼的姿态、视锥和图像宽高
export interface Grabbed {
  bitmap: Bitmap;
  box: Box;
  view: EyeView;
}

// 单步结果：pending 进行中；done 已完成；failed 失败——view 表示取景矩形不在该眼图像内(或头显姿态无效)，
// image 表示无法获取图像或读回失败，detail 为写入日志的原因
export type GrabStep =
  | { kind: 'pending' }
  | ({ kind: 'done' } & Grabbed)
  | { kind: 'failed'; fault: 'view' | 'image'; detail: string };

export interface GrabDeps {
  now(): number;                                             // 现在的时间(毫秒)
  gpu: Pick<SnapGpu, 'openEye' | 'poll' | 'lost'>;
  view(width: number, height: number): EyeView | null;       // 截图那只眼这一帧的姿态和视锥，配上图像的宽高；头显的姿态无效时为 null
}

const PENDING: GrabStep = { kind: 'pending' };

// 提交了的读回：token 是查进度用的，until 是最晚读完的时间(毫秒)
interface Reading { token: unknown; box: Box; view: EyeView; until: number }

export class Grab {
  private readonly deps: GrabDeps;
  private readonly eye: Eye;
  private readonly rect: Rect;
  private tries = 0;                        // 取过几次眼睛图像
  private retryAt = -Infinity;              // 下一次取眼睛图像最早的时间(毫秒)
  private image: EyeImage | null = null;    // 获取的眼睛图像；读回完成或取消时释放
  private reading: Reading | null = null;
  private ended: GrabStep | null = null;    // 结束时的结果；结束后 step 始终返回该结果

  // eye：取哪只眼的图像；rect：取景矩形
  constructor(deps: GrabDeps, eye: Eye, rect: Rect) {
    this.deps = deps;
    this.eye = eye;
    this.rect = rect;
  }

  // 推进一步。显卡设备丢失时释放图像并抛出该错误；其他错误视为取图失败(image)
  step(): GrabStep {
    if (this.ended) return this.ended;
    try {
      return this.reading ? this.read(this.reading) : this.open();
    } catch (e) {
      this.close();
      if (this.deps.gpu.lost(e)) {
        this.ended = { kind: 'failed', fault: 'image', detail: errorText(e) };
        throw e;
      }
      return this.end({ kind: 'failed', fault: 'image', detail: errorText(e) });
    }
  }

  // 取消取图：释放图像和进行中的读回
  cancel(): void {
    if (this.ended) return;
    this.close();
    this.ended = { kind: 'failed', fault: 'image', detail: 'cancelled' };
  }

  // 获取眼睛图像并提交读回；未到重试时间或当前无法获取图像时返回 pending
  private open(): GrabStep {
    const now = this.deps.now();
    if (now < this.retryAt) return PENDING;
    this.tries++;
    const image = this.deps.gpu.openEye(this.eye);
    if (!image) {
      if (this.tries >= GRAB_TRIES) return this.end({ kind: 'failed', fault: 'image', detail: `no eye image after ${this.tries} tries` });
      this.retryAt = now + GRAB_RETRY_MS;
      return PENDING;
    }
    this.image = image;
    const view = this.deps.view(image.width, image.height);
    if (!view) return this.end({ kind: 'failed', fault: 'view', detail: 'head pose is not valid' });
    const box = cropBox(view, this.rect);
    if (!box) return this.end({ kind: 'failed', fault: 'view', detail: `frame is outside the ${image.width}x${image.height} eye image` });
    this.reading = { token: image.begin(box), box, view, until: now + READ_MS };
    return PENDING;
  }

  // 检查读回是否完成；超过期限仍未完成视为取图失败
  private read(reading: Reading): GrabStep {
    const bitmap = this.deps.gpu.poll(reading.token);
    if (bitmap) return this.end({ kind: 'done', bitmap, box: reading.box, view: reading.view });
    if (this.deps.now() >= reading.until) return this.end({ kind: 'failed', fault: 'image', detail: `readback not finished after ${READ_MS} ms` });
    return PENDING;
  }

  // 记录结果并释放图像
  private end(result: GrabStep): GrabStep {
    this.close();
    this.ended = result;
    return result;
  }

  private close(): void {
    const image = this.image;
    this.image = null;
    this.reading = null;
    image?.close();
  }
}
