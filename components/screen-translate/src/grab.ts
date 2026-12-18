// 一次取图的流程(经 ctx.xr 读回眼睛图像，不依赖原生库)：先各读两只眼图像左上角的一个像素，得到图像的宽高、视锥和眼睛相对头显的变换 →
// 以最新一帧的头显姿态计算取景矩形在各眼图像中所占的区域 → 请求读回 → 读回的结果带有取图那一帧的头显姿态，换算都以它为准。
// SteamVR 刚启动时可能无法提供图像，间隔 GRAB_RETRY_MS 重试，最多 GRAB_TRIES 次。每帧调用一次 step，各步骤均不阻塞。
//
// 文字取自主眼的图像；另一只眼的图像用于计算文字的距离，须与主眼取自同一帧。游戏每帧更新两只眼的图像，依次复制期间画面可能已更新，
// 因此一轮里同一时刻依次请求：主眼的整块、另一只眼的整块，再各读两只眼区域里均匀分布的 STRIPS 行(每行一次读回)。
// 运行时把同一帧收到的请求按次序挨着复制，各行排在两个整块之后；各行的像素与整块里对应的行均相同，即两个整块取自同一帧，
// 否则重新读取一轮，最多 PAIR_TRIES 轮。

import type { XrBox as Box, XrEye, XrEyeImage } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { mul, type Mat34 } from '../../_shared/mat.ts';
import { errorText } from '../../_shared/util.ts';
import { asMat, cropBox, pairBox, type EyeView, type Rect } from './frame.ts';

export const GRAB_RETRY_MS = 200;   // 无法获取眼睛图像时的重试间隔(毫秒)
export const GRAB_TRIES = 10;       // 获取眼睛图像的最大尝试次数
export const PAIR_TRIES = 4;        // 为取得同一帧的两只眼，请求读回的最大轮数
export const STRIPS = 8;            // 每只眼的整块之后再读回的行数，用于核对整块取自同一帧
export const PROBE: Box = { left: 0, top: 0, right: 1, bottom: 1 };   // 了解一只眼的图像时读回的区域

// 区域 box 里用于核对的各行(每行是一个单行的区域)：均匀分布，区域不足 STRIPS 行时每行一个
export function stripsOf(box: Box): Box[] {
  const height = box.bottom - box.top;
  const count = Math.min(STRIPS, height);
  return Array.from({ length: count }, (_, i) => {
    const top = box.top + Math.floor((i + 0.5) * height / count);
    return { left: box.left, top, right: box.right, bottom: top + 1 };
  });
}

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
  now(): number;                                         // 现在的时间(毫秒)
  eye(eye: XrEye, box: Box): Promise<XrEyeImage | null>; // 读回一只眼图像里的一块(姿态在站立空间里)；取不到时为 null
  head(): Mat34 | null;                                  // 最新一帧头显的姿态；无效时为 null
  log(text: string): void;                               // 取到图像时记一行：读了几轮、有没有同一帧的另一只眼
}

const PENDING: GrabStep = { kind: 'pending' };

// 一只眼的图像：宽高、视锥、眼睛相对头显的变换
type EyeInfo = Pick<XrEyeImage, 'width' | 'height' | 'frustum' | 'eyeToHead'>;

// 这一只眼在头显姿态 head 下的视图
const viewOf = (info: EyeInfo, head: Mat34): EyeView => ({
  head, pose: mul(head, asMat(info.eyeToHead)), frustum: info.frustum, width: info.width, height: info.height,
});

// 读回的一块用不了的原因：没读回来(image)，取图那一帧头显姿态无效(view)，像素数不对(image)
interface Unusable {
  fault: 'view' | 'image';
  detail: string;
}

// 读回的一块换成图像和取图那一帧的视图；用不了时给出原因
function shotOf(image: XrEyeImage | null): EyeShot | Unusable {
  if (!image) return { fault: 'image', detail: 'the eye image was not read back' };
  if (!image.head.valid) return { fault: 'view', detail: 'head pose was not valid when the eye image was taken' };
  const { box } = image;
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  if (image.rgba.length !== width * height * 4) return { fault: 'image', detail: `the eye image has ${image.rgba.length} bytes, not ${width}x${height} pixels` };
  return { bitmap: { width, height, rgba: image.rgba }, box, view: viewOf(image, asMat(image.head.mat)) };
}

const usable = (shot: EyeShot | Unusable | undefined): EyeShot | null => (shot && 'bitmap' in shot ? shot : null);

// 单行的读回 strip 与整块 full 里同一行的像素相同；strip 用不了、不在整块里时为 false
function sameRow(full: EyeShot, strip: EyeShot | null): boolean {
  if (!strip || strip.box.left !== full.box.left || strip.box.right !== full.box.right || strip.box.top < full.box.top || strip.box.bottom > full.box.bottom) return false;
  const row = full.bitmap.width * 4;
  const from = (strip.box.top - full.box.top) * row;
  return Buffer.compare(full.bitmap.rgba.subarray(from, from + strip.bitmap.rgba.length), strip.bitmap.rgba) === 0;
}

// 进行中的一步：等着的读回和收到结果后要做的事
interface Waiting {
  done: boolean;
  result: GrabStep | null;
}

export class Grab {
  private readonly deps: GrabDeps;
  private readonly eye: XrEye;
  private readonly rect: Rect;
  private tries = 0;                        // 了解过几次眼睛图像
  private rounds = 0;                       // 已请求读回的轮数
  private retryAt = -Infinity;              // 下一次了解眼睛图像最早的时间(毫秒)
  private eyes: { main: EyeInfo; other: EyeInfo | null } | null = null;   // 两只眼的图像；了解之后才有
  private first: EyeShot | null = null;     // 第一轮读到的主眼图像(重读时头显姿态无效则用它)
  private waiting: Waiting | null = null;   // 等着的读回
  private ended: GrabStep | null = null;    // 结束时的结果；结束后 step 始终返回该结果

  // eye：主眼；rect：取景矩形
  constructor(deps: GrabDeps, eye: XrEye, rect: Rect) {
    this.deps = deps;
    this.eye = eye;
    this.rect = rect;
  }

  // 另一只眼
  private get mate(): XrEye {
    return this.eye === 0 ? 1 : 0;
  }

  // 推进一步
  step(): GrabStep {
    if (this.ended) return this.ended;
    const { waiting } = this;
    if (waiting) {
      if (!waiting.done) return PENDING;
      this.waiting = null;
      if (waiting.result) return this.end(waiting.result);
    }
    if (this.eyes) return this.submit(this.eyes);
    return this.probe();
  }

  // 取消取图：之后到的读回都不用
  cancel(): void {
    if (this.ended) return;
    this.waiting = null;
    this.ended = { kind: 'failed', fault: 'image', detail: 'cancelled' };
  }

  // 等 work 做完；做完时返回的不是 null 就是这次取图的结果，是 null 时下一步接着做
  private wait(work: Promise<GrabStep | null>): GrabStep {
    const waiting: Waiting = { done: false, result: null };
    this.waiting = waiting;
    work.then(result => {
      waiting.result = result;
    }, (e: unknown) => {
      waiting.result = { kind: 'failed', fault: 'image', detail: errorText(e) };
    }).finally(() => {
      waiting.done = true;
    });
    return PENDING;
  }

  // 读两只眼图像的一个像素，了解它们；未到重试时间时返回 pending，当前无法获取主眼的图像时过一会再试
  private probe(): GrabStep {
    const now = this.deps.now();
    if (now < this.retryAt) return PENDING;
    this.tries++;
    return this.wait(Promise.all([this.deps.eye(this.eye, PROBE), this.deps.eye(this.mate, PROBE)]).then(([main, other]) => {
      if (main) {
        this.eyes = { main, other };
        return null;
      }
      if (this.tries >= GRAB_TRIES) return { kind: 'failed', fault: 'image', detail: `no eye image after ${this.tries} tries` };
      this.retryAt = this.deps.now() + GRAB_RETRY_MS;
      return null;
    }));
  }

  // 以最新一帧的头显姿态计算各眼的裁剪区域，请求一轮读回。取景矩形不在主眼的图像内或头显姿态无效时不请求：
  // 第一轮记为失败(view)，重读时采用第一轮的主眼图像
  private submit(eyes: { main: EyeInfo; other: EyeInfo | null }): GrabStep {
    const head = this.deps.head();
    const view = head && viewOf(eyes.main, head);
    const box = view && cropBox(view, this.rect);
    if (!view || !box) {
      if (this.first) return this.end({ kind: 'done', ...this.first, pair: null });
      return this.end({ kind: 'failed', fault: 'view', detail: view ? `frame is outside the ${eyes.main.width}x${eyes.main.height} eye image` : 'head pose is not valid' });
    }
    const other = head && eyes.other && pairBox(view, viewOf(eyes.other, head), box);
    this.rounds++;
    const rows = stripsOf(box);
    const mainRead = this.deps.eye(this.eye, box);
    if (!other) return this.wait(mainRead.then(image => this.settle(shotOf(image), null, false)));
    const otherRead = this.deps.eye(this.mate, other);
    const mainRows = rows.map(row => this.deps.eye(this.eye, row));
    const otherRows = stripsOf(other).map(row => this.deps.eye(this.mate, row));
    return this.wait(Promise.all([mainRead, otherRead, Promise.all(mainRows), Promise.all(otherRows)]).then(([main, mate, mainStrips, mateStrips]) => {
      const pair = usable(shotOf(mate));
      const mainShot = shotOf(main);
      const full = usable(mainShot);
      const steady = full !== null && pair !== null
        && mainStrips.every(s => sameRow(full, usable(shotOf(s)))) && mateStrips.every(s => sameRow(pair, usable(shotOf(s))));
      return this.settle(mainShot, steady ? pair : null, true);
    }));
  }

  // 一轮读回的结果：主眼的用不了时取图失败(原因是主眼那一块的)，重读时用第一轮的主眼图像；
  // pair 是核对过与主眼同一帧的另一只眼(没有时为 null)。要另一只眼(paired)却没有时再读一轮，轮数用完时只给主眼的图像
  private settle(first: EyeShot | Unusable, pair: EyeShot | null, paired: boolean): GrabStep | null {
    const main = usable(first);
    if (!main) {
      if (this.first) return { kind: 'done', ...this.first, pair: null };
      const why = 'bitmap' in first ? { fault: 'image' as const, detail: 'the eye image was not read back' } : first;
      return { kind: 'failed', fault: why.fault, detail: why.detail };
    }
    this.first ??= main;
    if (paired && !pair && this.rounds < PAIR_TRIES) return null;
    return { kind: 'done', ...main, pair };
  }

  // 记录结果；取到图像时记一行日志
  private end(result: GrabStep): GrabStep {
    this.ended = result;
    if (result.kind === 'done') {
      const { rounds } = this;
      this.deps.log(`eye image read in ${rounds} ${rounds === 1 ? 'round' : 'rounds'}, ${result.pair ? 'both eyes are from the same frame' : 'no image of the other eye from the same frame'}`);
    }
    return result;
  }
}
