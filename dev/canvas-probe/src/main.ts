// 开发用的画布页面探针(独立进程)：打开自己的画布页面，作为一个待命、不显示的悬浮层的来源。连上 VR 运行时后逐版更换页面的颜色：
// 页面回执后请求重画(CanvasFeed.repaint)，快照报出这次请求的画面进入纹理后停画，再换下一版；全部完成后把各版的用时发布为本组件的状态。
// 冒烟检查在模拟模式里装上它，核对重画请求从组件进程经核心、VR 运行时回到快照的整条链路，最后一版的颜色从悬浮层读回的画面里核对；
// 不在预装列表和安装包里。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { LOADED, PAINT, PAINTED, type Paint } from './channels.ts';

export const LAYER = 'sheet';            // 悬浮层的键
export const SIDE = 64;                  // 页面的宽高(CSS 像素)
export const COLORS: readonly (readonly [number, number, number])[] = [[200, 40, 40], [40, 200, 40], [40, 40, 200], [200, 160, 40]];   // 各版的颜色(RGB)
export const TURN_MS = 10_000;           // 一版从发送到画面进入纹理最多等这么久(毫秒)
const FPS = 10;                          // 页面的帧率上限

// 探针的状态：进行中；完成(各版从发送到画面进入纹理的毫秒数)；失败
export type ProbeState =
  | { phase: 'painting' }
  | { phase: 'done'; ms: number[] }
  | { phase: 'failed'; reason: string };

// 这里用到的宿主服务
export type ProbeContext = Pick<MainContext, 'xr' | 'canvas' | 'bus' | 'state' | 'log'> & {
  effect(run: () => () => void): unknown;   // run 返回的函数在组件卸载时调
};

export function mount(ctx: ProbeContext): void {
  const xr = ctx.xr.acquire({ spaces: ['standing'], frames: true });
  const feed = ctx.canvas.open('canvas.js', { width: SIDE, height: SIDE, scale: 1, fps: FPS });
  // 放在脚下，不显示，不与任何射线相交
  xr.setLayers([{
    key: LAYER, name: 'FoxPanel canvas probe', source: { canvas: 'canvas.js' },
    place: { space: 'standing', mat: [1, 0, 0, 0, 0, 1, 0, -5, 0, 0, 1, 0] }, meters: 0.1, shown: false, standby: true,
  }]);
  const ms: number[] = [];                                             // 已完成的各版的用时；下一版的版本号是它的长度
  let turn: { sent: number; request: number | null } | null = null;    // 进行中的一版：发送的时间、重画请求的编号(收到回执之前为 null)
  let ended = false;
  ctx.state.set({ phase: 'painting' } satisfies ProbeState);

  const finish = (state: ProbeState): void => {
    ended = true;
    ctx.state.set(state);
    ctx.log(`canvas probe: ${JSON.stringify(state)}`, state.phase === 'done' ? 'info' : 'error');
  };
  const send = (): void => {
    const color = COLORS[ms.length];
    if (color) ctx.bus.send(PAINT, { rev: ms.length, color: `rgb(${color.join(' ')})` } satisfies Paint);
  };
  feed.onState((state, detail) => {
    if (!ended && state === 'failed') finish({ phase: 'failed', reason: `the page cannot open: ${detail ?? 'unknown'}` });
  });
  // 页面加载完成的时间不定：发送在加载之前的一版由页面请求后重发
  ctx.bus.on(LOADED, () => { if (turn && !ended) send(); });
  ctx.bus.on(PAINTED, rev => {
    if (turn && !ended && turn.request === null && rev === ms.length) turn.request = feed.repaint();
  });
  xr.onFrame(frame => {
    if (ended || frame.session !== 'tracking') return;
    const now = performance.now();
    if (!turn) {
      turn = { sent: now, request: null };
      feed.setPainting(true);
      return send();
    }
    if (turn.request !== null && (frame.layers[LAYER]?.repaint ?? 0) >= turn.request) {
      ms.push(Math.round(now - turn.sent));
      turn = null;
      feed.setPainting(false);
      if (ms.length === COLORS.length) finish({ phase: 'done', ms });
    } else if (now - turn.sent >= TURN_MS) {
      finish({ phase: 'failed', reason: `version ${ms.length} ${turn.request === null ? 'was not drawn' : 'did not reach the overlay'} in ${TURN_MS} ms` });
    }
  });
  ctx.effect(() => () => {
    ended = true;
    feed.close();
    xr.release();
  });
}

export default {
  name: 'yanuo.canvas-probe',
  apply: (ctx: MainContext): void => mount(ctx),
};
