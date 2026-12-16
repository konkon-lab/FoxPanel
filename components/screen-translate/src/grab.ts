// 一次取图的流程(不依赖原生库)：获取两只眼的图像 → 以本帧的头显姿态和图像实际宽高计算取景矩形所占区域 → 提交读回 → 逐帧检查读回是否完成，
// READ_MS 内未完成视为取图失败。SteamVR 刚启动时可能无法提供图像，间隔 GRAB_RETRY_MS 重试，最多 GRAB_TRIES 次。
// 每帧调用一次 step，各步骤均不阻塞。
//
// 文字取自主眼的图像；另一只眼的图像用于计算文字的距离，须与主眼取自同一帧。游戏每帧更新两只眼的图像，依次复制期间画面可能已更新，
// 因此按主眼、另一只眼的次序读取两遍，两遍的像素均相同即为同一帧；否则重新读取，最多 PAIR_TRIES 次。

import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Box } from '../../_shared/d3d/device.ts';
import { EYE_LEFT, EYE_RIGHT, type Eye } from '../../_shared/openvr/structs.ts';
import { errorText } from '../../_shared/util.ts';
import type { EyeImage, SnapGpu } from './api.ts';
import { cropBox, pairBox, type EyeView, type Rect } from './frame.ts';

export const GRAB_RETRY_MS = 200;   // 无法获取眼睛图像时的重试间隔(毫秒)
export const GRAB_TRIES = 10;       // 获取眼睛图像的最大尝试次数
export const READ_MS = 2000;        // 读回提交后超过此时长(毫秒)仍未完成视为取图失败
export const PAIR_TRIES = 4;        // 为取得同一帧的两只眼，提交读回的最大次数

// 一只眼的图像：bitmap 为眼睛图像中 box 区域的像素，view 为获取图像那一帧该眼的姿态、视锥和图像宽高
export interface EyeShot {
  bitmap: Bitmap;
  box: Box;
  view: EyeView;
}

// 获取的图像：主眼的图像；pair 为同一帧另一只眼的图像，未能取得时为 null
export interface Grabbed extends EyeShot {
  pair: EyeShot | null;
}

// 单步结果：pending 进行中；done 已完成；failed 失败——view 表示取景矩形不在该眼图像内(或头显姿态无效)，
// image 表示无法获取图像或读回失败，detail 为写入日志的原因
export type GrabStep =
  | { kind: 'pending' }
  | { kind: 'done' } & Grabbed
  | { kind: 'failed'; fault: 'view' | 'image'; detail: string };

export interface GrabDeps {
  now(): number;                                             // 现在的时间(毫秒)
  gpu: Pick<SnapGpu, 'openEye' | 'poll' | 'lost'>;
  view(eye: Eye, width: number, height: number): EyeView | null;   // 一只眼本帧的姿态和视锥，附带图像的宽高；头显姿态无效时为 null
}

const PENDING: GrabStep = { kind: 'pending' };

// 一只眼的图像中要读取的区域
interface Target { image: EyeImage; box: Box; view: EyeView }
// 已提交的一次读回：token 用于查询进度，bitmap 为已读回的像素
interface Read { target: Target; token: unknown; bitmap: Bitmap | null }
// 已提交的一组读回：reads 依次为主眼、另一只眼，及第二遍读取的主眼、另一只眼；没有另一只眼的图像时仅有主眼。until 为读取的截止时间(毫秒)
interface Reading { reads: readonly Read[]; until: number }

const samePixels = (a: EyeShot, b: EyeShot | undefined): boolean => b !== undefined && Buffer.compare(a.bitmap.rgba, b.bitmap.rgba) === 0;

export class Grab {
  private readonly deps: GrabDeps;
  private readonly eye: Eye;
  private readonly rect: Rect;
  private tries = 0;                        // 取过几次眼睛图像
  private rounds = 0;                       // 已提交读回的次数
  private retryAt = -Infinity;              // 下一次取眼睛图像最早的时间(毫秒)
  private images: { main: EyeImage; other: EyeImage | null } | null = null;   // 两只眼的图像；读回完成或取消时释放
  private reading: Reading | null = null;
  private ended: GrabStep | null = null;    // 结束时的结果；结束后 step 始终返回该结果

  // eye：主眼；rect：取景矩形
  constructor(deps: GrabDeps, eye: Eye, rect: Rect) {
    this.deps = deps;
    this.eye = eye;
    this.rect = rect;
  }

  // 另一只眼
  private get mate(): Eye {
    return this.eye === EYE_LEFT ? EYE_RIGHT : EYE_LEFT;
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
    const main = this.deps.gpu.openEye(this.eye);
    if (!main) {
      if (this.tries >= GRAB_TRIES) return this.end({ kind: 'failed', fault: 'image', detail: `no eye image after ${this.tries} tries` });
      this.retryAt = now + GRAB_RETRY_MS;
      return PENDING;
    }
    // 主眼的图像在获取另一只眼之前记录，获取出错时一并释放
    this.images = { main, other: null };
    this.images.other = this.deps.gpu.openEye(this.mate);
    const fault = this.submit(this.images);
    return fault === null ? PENDING : this.end({ kind: 'failed', fault: 'view', detail: fault });
  }

  // 以本帧的姿态计算各眼的裁剪区域，提交一组读回。取景矩形不在主眼的图像内或头显姿态无效时不提交，返回原因
  private submit({ main: image, other: second }: { main: EyeImage; other: EyeImage | null }): string | null {
    const view = this.deps.view(this.eye, image.width, image.height);
    if (!view) return 'head pose is not valid';
    const box = cropBox(view, this.rect);
    if (!box) return `frame is outside the ${image.width}x${image.height} eye image`;
    const main = { image, box, view };
    const other = second && this.matching(main, second);
    const targets = other ? [main, other, main, other] : [main];
    this.rounds++;
    this.reading = { reads: targets.map(target => ({ target, token: target.image.begin(target.box), bitmap: null })), until: this.deps.now() + READ_MS };
    return null;
  }

  // 另一只眼的图像中可能出现主眼所取内容的区域；不在该图像内时为 null
  private matching(main: Target, image: EyeImage): Target | null {
    const view = this.deps.view(this.mate, image.width, image.height);
    const box = view && pairBox(main.view, view, main.box);
    return box && { image, box, view };
  }

  // 检查读回是否完成；超过期限仍未完成视为取图失败
  private read({ reads, until }: Reading): GrabStep {
    const shots = reads.flatMap((read): EyeShot[] => {
      read.bitmap ??= this.deps.gpu.poll(read.token);
      const { bitmap, target: { box, view } } = read;
      return bitmap ? [{ bitmap, box, view }] : [];
    });
    const [main, other, ...again] = shots;
    if (!main || shots.length < reads.length) {
      if (this.deps.now() >= until) return this.end({ kind: 'failed', fault: 'image', detail: `readback not finished after ${READ_MS} ms` });
      return PENDING;
    }
    const steady = again.every((shot, i) => samePixels(shot, shots[i]));
    if (!steady && this.images && this.rounds < PAIR_TRIES && this.submit(this.images) === null) return PENDING;
    return this.end({ kind: 'done', ...main, pair: steady && other ? other : null });
  }

  // 记录结果并释放图像
  private end(result: GrabStep): GrabStep {
    this.close();
    this.ended = result;
    return result;
  }

  private close(): void {
    const { images } = this;
    this.images = null;
    this.reading = null;
    images?.main.close();
    images?.other?.close();
  }
}
