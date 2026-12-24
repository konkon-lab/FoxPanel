// 画布页面探针的画布页面：以收到的颜色铺满页面，等待两个动画帧(画面已提交)后发送回执；加载完成时请求当前的一版。

import type { CanvasContext } from '@konkon-lab/foxpanel-sdk';
import { LOADED, PAINT, PAINTED, readPaint } from './channels.ts';

export default {
  name: 'yanuo.canvas-probe',
  apply(ctx: CanvasContext): void {
    ctx.effect(() => ctx.slot.mount(el => {
      const fill = document.createElement('div');
      Object.assign(fill.style, { position: 'fixed', inset: '0' });
      el.append(fill);
      const off = ctx.bus.on(PAINT, raw => {
        const paint = readPaint(raw);
        if (!paint) return;
        fill.style.background = paint.color;
        requestAnimationFrame(() => requestAnimationFrame(() => ctx.bus.send(PAINTED, paint.rev)));
      });
      ctx.bus.send(LOADED);
      return off;
    }));
  },
};
