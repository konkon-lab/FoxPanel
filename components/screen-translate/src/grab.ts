// 一次取图的流程(经 ctx.xr 读回眼睛图像，不依赖原生库)：先各读两只眼图像左上角的一个像素，得到图像的宽高、视锥和眼睛相对头显的变换 →
// 以最新一帧的头显姿态计算取景矩形在各眼图像中所占的区域 → 请求读回 → 读回的结果带有取图那一帧的头显姿态，换算都以它为准。
// SteamVR 刚启动时可能无法提供图像，间隔 GRAB_RETRY_MS 重试，最多 GRAB_TRIES 次。
//
// 文字取自主眼的图像；另一只眼的图像用于计算文字的距离，须与主眼取自同一帧。游戏每帧更新两只眼的图像，依次复制期间画面可能已更新，
// 因此一轮里同一时刻依次请求：主眼的整块、另一只眼的整块，再各读两只眼区域里均匀分布的 STRIPS 行(每行一次读回)。
// 运行时把同一帧收到的请求按次序挨着复制，各行排在两个整块之后；各行的像素与整块里对应的行均相同，即两个整块取自同一帧，
// 否则重新读取一轮，最多 PAIR_TRIES 轮。

import type { XrBox as Box, XrEye, XrEyeImage } from '@konkon-lab/foxpanel-sdk';
import { unlessAborted } from '../../_shared/abortable.ts';
import { RGBA_BYTES, type Bitmap } from '../../_shared/bitmap.ts';
import { mul, type Mat34 } from '../../_shared/mat.ts';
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

// 取图失败：view 表示取景矩形不在该眼图像内(或头显姿态无效)，image 表示无法获取图像或读回失败，detail 为写入日志的原因
export interface GrabFailure {
  kind: 'failed';
  fault: 'view' | 'image';
  detail: string;
}
export type GrabResult = { kind: 'done' } & Grabbed | GrabFailure;

export interface GrabDeps {
  eye(eye: XrEye, box: Box): Promise<XrEyeImage | null>; // 读回一只眼图像里的一块(姿态在站立空间里)；取不到时为 null
  head(): Mat34 | null;                                  // 最新一帧头显的姿态；无效时为 null
  after(ms: number, run: () => void): () => void;        // ms 毫秒后调 run；返回的函数取消它
  log(text: string): void;                               // 取到图像时记一行：读了几轮、有没有同一帧的另一只眼
}

// 一只眼的图像：宽高、视锥、眼睛相对头显的变换
type EyeInfo = Pick<XrEyeImage, 'width' | 'height' | 'frustum' | 'eyeToHead'>;

// 两只眼的图像；无法获取另一只眼的图像时 other 为 null
interface Eyes {
  main: EyeInfo;
  other: EyeInfo | null;
}

// 一轮读回的区域；不读另一只眼时 other 为 null
interface Areas {
  kind: 'areas';
  main: Box;
  other: Box | null;
}

// 读回的一块：可用时为图像和取图那一帧的视图
type Piece = { kind: 'shot'; shot: EyeShot } | GrabFailure;

// 另一只眼
const mateOf = (eye: XrEye): XrEye => (eye === 0 ? 1 : 0);

// 这一只眼在头显姿态 head 下的视图
const viewOf = (info: EyeInfo, head: Mat34): EyeView => ({
  head, pose: mul(head, asMat(info.eyeToHead)), frustum: info.frustum, width: info.width, height: info.height,
});

// 头显姿态为 head 时取景矩形在各眼图像中的区域；矩形不在主眼的图像内、姿态无效时为失败(view)
function areasOf({ main, other }: Eyes, head: Mat34 | null, rect: Rect): Areas | GrabFailure {
  if (!head) return { kind: 'failed', fault: 'view', detail: 'head pose is not valid' };
  const view = viewOf(main, head);
  const box = cropBox(view, rect);
  if (!box) return { kind: 'failed', fault: 'view', detail: `frame is outside the ${main.width}x${main.height} eye image` };
  return { kind: 'areas', main: box, other: other && pairBox(view, viewOf(other, head), box) };
}

// 收窄读回的一块：没读回来(image)、取图那一帧头显姿态无效(view)、像素数不对(image)的不可用
function pieceOf(image: XrEyeImage | null): Piece {
  if (!image) return { kind: 'failed', fault: 'image', detail: 'the eye image was not read back' };
  if (!image.head.valid) return { kind: 'failed', fault: 'view', detail: 'head pose was not valid when the eye image was taken' };
  const { box } = image;
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  if (image.rgba.length !== width * height * RGBA_BYTES) return { kind: 'failed', fault: 'image', detail: `the eye image has ${image.rgba.length} bytes, not ${width}x${height} pixels` };
  return { kind: 'shot', shot: { bitmap: { width, height, rgba: image.rgba }, box, view: viewOf(image, asMat(image.head.mat)) } };
}

// 单行的读回 strip 与整块 full 里同一行的像素相同；strip 不可用、不在整块里时为 false
function sameRow(full: EyeShot, strip: Piece): boolean {
  if (strip.kind === 'failed') return false;
  const { box, bitmap } = strip.shot;
  if (box.left !== full.box.left || box.right !== full.box.right || box.top < full.box.top || box.bottom > full.box.bottom) return false;
  const row = full.bitmap.width * RGBA_BYTES;
  const from = (box.top - full.box.top) * row;
  return Buffer.compare(full.bitmap.rgba.subarray(from, from + bitmap.rgba.length), bitmap.rgba) === 0;
}

// 读一轮：主眼的整块，和核对过与它同一帧的另一只眼(没有时为 null)。全部请求在同一段同步代码里发出，使运行时在同一帧收到
async function readRound(deps: GrabDeps, eye: XrEye, areas: Areas): Promise<{ main: Piece; pair: EyeShot | null }> {
  const read = (from: XrEye, box: Box): Promise<Piece> => deps.eye(from, box).then(pieceOf);
  const { main: box, other } = areas;
  if (!other) return { main: await read(eye, box), pair: null };
  const mate = mateOf(eye);
  const [main, pair, mainRows, pairRows] = await Promise.all([
    read(eye, box),
    read(mate, other),
    Promise.all(stripsOf(box).map(row => read(eye, row))),
    Promise.all(stripsOf(other).map(row => read(mate, row))),
  ]);
  if (main.kind === 'failed' || pair.kind === 'failed') return { main, pair: null };
  const steady = mainRows.every(row => sameRow(main.shot, row)) && pairRows.every(row => sameRow(pair.shot, row));
  return { main, pair: steady ? pair.shot : null };
}

// 读两只眼图像的一个像素，了解它们；无法获取主眼的图像时间隔一段时间重试，次数用完时为 null
async function probe(deps: GrabDeps, eye: XrEye, signal: AbortSignal): Promise<Eyes | null> {
  for (let tries = 1; ; tries++) {
    const [main, other] = await unlessAborted(Promise.all([deps.eye(eye, PROBE), deps.eye(mateOf(eye), PROBE)]), signal);
    if (main) return { main, other };
    if (tries === GRAB_TRIES) return null;
    let cancel = (): void => {};
    const pause = new Promise<void>(resolve => { cancel = deps.after(GRAB_RETRY_MS, resolve); });
    await unlessAborted(pause, signal).finally(cancel);
  }
}

// 获取取景矩形 rect 处的眼睛图像，eye 为主眼。signal 中止时不再请求，并按它的原因失败；读回出错时同样失败
export async function grab(deps: GrabDeps, eye: XrEye, rect: Rect, signal: AbortSignal): Promise<GrabResult> {
  const eyes = await probe(deps, eye, signal);
  if (!eyes) return { kind: 'failed', fault: 'image', detail: `no eye image after ${GRAB_TRIES} tries` };
  const done = (shot: EyeShot, pair: EyeShot | null, rounds: number): GrabResult => {
    deps.log(`eye image read in ${rounds} ${rounds === 1 ? 'round' : 'rounds'}, ${pair ? 'both eyes are from the same frame' : 'no image of the other eye from the same frame'}`);
    return { kind: 'done', ...shot, pair };
  };
  let first: EyeShot | null = null;   // 第一轮读到的主眼图像：重读时无法计算区域、主眼的整块不可用则采用它
  for (let rounds = 1; ; rounds++) {
    const areas = areasOf(eyes, deps.head(), rect);
    if (areas.kind === 'failed') return first ? done(first, null, rounds - 1) : areas;
    const { main, pair } = await unlessAborted(readRound(deps, eye, areas), signal);
    if (main.kind === 'failed') return first ? done(first, null, rounds) : main;
    first ??= main.shot;
    if (pair || !areas.other || rounds === PAIR_TRIES) return done(main.shot, pair, rounds);
  }
}
