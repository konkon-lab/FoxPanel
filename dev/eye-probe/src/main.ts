// 开发用的眼睛图像探针(独立进程)：经 ctx.xr 取用 VR 运行时，连上后读回两只眼的整张图像各一次，同一时刻再各读正中的一行，
// 把每只眼图像的宽高、字节数、全部字节的和、左上角和右下角的颜色，以及两只眼是否取自同一帧发布为本组件的状态。
// 冒烟检查在模拟模式里装上它，核对大尺寸眼睛图像从显卡读回、交给组件进程的整条链路；不在预装列表和安装包里。

import type { MainContext, XrBox, XrEye, XrEyeImage, XrHandle } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../../components/_shared/util.ts';

const RETRY_MS = 500;                  // 读不到时隔这么久再读(毫秒)
const TRIES = 10;                      // 最多读这么多次
const PIXEL: XrBox = { left: 0, top: 0, right: 1, bottom: 1 };   // 了解图像的宽高时读的区域

// 一只眼的整张图像：宽高、像素的字节数、全部字节的和(按 2³² 回绕)、左上角和右下角的颜色(RGBA)
export interface EyeReport {
  width: number;
  height: number;
  bytes: number;
  sum: number;
  first: number[];
  last: number[];
}

// 探针的状态：还在读；读到了(steady = 两只眼各自正中的一行和整张图里的那一行相同，ms 是从请求到两张图都到的时间)；读不到
export type ProbeState =
  | { phase: 'reading' }
  | { phase: 'done'; eyes: [EyeReport, EyeReport]; steady: boolean; ms: number }
  | { phase: 'failed'; reason: string };

// 这里用到的宿主服务
export interface ProbeContext {
  xr: MainContext['xr'];
  state: MainContext['state'];
  log: MainContext['log'];
  effect(run: () => () => void): unknown;   // run 返回的函数在组件卸载时调
}

function reportOf(image: XrEyeImage): EyeReport {
  const { rgba } = image;
  let sum = 0;
  for (let i = 0; i < rgba.length; i++) sum = (sum + (rgba[i] ?? 0)) >>> 0;
  return { width: image.width, height: image.height, bytes: rgba.length, sum, first: [...rgba.subarray(0, 4)], last: [...rgba.subarray(rgba.length - 4)] };
}

// 单行的读回 row 和整张图 full 里的那一行相同
function sameRow(full: XrEyeImage, row: XrEyeImage | null): boolean {
  if (!row) return false;
  const bytes = full.width * 4;
  const from = row.box.top * bytes;
  return Buffer.compare(full.rgba.subarray(from, from + bytes), row.rgba) === 0;
}

// 读一次：先各读一个像素了解宽高，再同一时刻请求两只眼的整张图和各自正中的一行
async function read(xr: XrHandle): Promise<ProbeState> {
  const sizes = await Promise.all(([0, 1] as const).map(eye => xr.eye(eye, PIXEL, 'standing')));
  const [left, right] = sizes;
  if (!left || !right) return { phase: 'failed', reason: 'no eye image' };
  const started = performance.now();
  const whole = (image: XrEyeImage): XrBox => ({ left: 0, top: 0, right: image.width, bottom: image.height });
  const middle = (image: XrEyeImage): XrBox => ({ left: 0, top: image.height >> 1, right: image.width, bottom: (image.height >> 1) + 1 });
  const ask = (eye: XrEye, box: XrBox): Promise<XrEyeImage | null> => xr.eye(eye, box, 'standing');
  const [a, b, rowA, rowB] = await Promise.all([ask(0, whole(left)), ask(1, whole(right)), ask(0, middle(left)), ask(1, middle(right))]);
  if (!a || !b) return { phase: 'failed', reason: 'the whole eye image was not read back' };
  return { phase: 'done', eyes: [reportOf(a), reportOf(b)], steady: sameRow(a, rowA) && sameRow(b, rowB), ms: Math.round(performance.now() - started) };
}

// 取用运行时(要眼睛图像)，连上后读，读不到时隔 RETRY_MS 再读，最多 TRIES 次；卸载时放掉
export function mount(ctx: ProbeContext): void {
  const xr = ctx.xr.acquire({ spaces: ['standing'], frames: true, eyes: true });
  let tries = 0;
  let busy = false;
  let ended = false;
  let nextAt = 0;
  ctx.state.set({ phase: 'reading' } satisfies ProbeState);
  const finish = (state: ProbeState): void => {
    ended = true;
    ctx.state.set(state);
    ctx.log(`eye probe: ${JSON.stringify(state)}`, state.phase === 'done' ? 'info' : 'warn');
  };
  xr.onFrame(frame => {
    if (ended || busy || frame.session !== 'tracking' || performance.now() < nextAt) return;
    busy = true;
    tries++;
    read(xr).then(state => {
      if (state.phase === 'done' || tries >= TRIES) return finish(state);
      nextAt = performance.now() + RETRY_MS;
    }, (e: unknown) => finish({ phase: 'failed', reason: errorText(e) })).finally(() => {
      busy = false;
    });
  });
  ctx.effect(() => () => {
    ended = true;
    xr.release();
  });
}

export default {
  name: 'yanuo.eye-probe',
  apply: (ctx: MainContext): void => mount(ctx),
};
