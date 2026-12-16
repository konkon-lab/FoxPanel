// 译文页(本组件的画布页面)：按主进程部分发送的内容，在各段原文的位置绘制文字(译文，或切换后的原文)——
// 底色按当前版本的不透明度覆盖原文，字号取该块内可容纳的最大值；
// 最小字号仍无法容纳时向下扩展，扩展至极限仍无法容纳时在末尾显示省略号(完整译文见结果面板)。
// 尚无译文的段落绘制虚线框。绘制完成后向主进程部分发送回执；页面加载完成时向其请求当前内容。

import type { CanvasContext } from '@konkon-lab/foxpanel-sdk';
import { readSheet, type Block, type Sheet } from './blocks.ts';
import { DRAWN, SHEET, SHEET_READY } from './channels.ts';
import { withOpacity } from './color.ts';
import { fitSize, FONT_MIN } from './fit.ts';

const FONT_SHARE = 0.9;   // 译文字号上限为原文行高的此倍数

const CSS = `
.st-sheet { position:fixed; inset:0; overflow:hidden; }
.st-block { position:absolute; box-sizing:border-box; overflow:hidden; padding:2px 4px; border-radius:4px; white-space:pre-wrap; overflow-wrap:anywhere;
  line-height:1.25; font-family:system-ui, "Microsoft YaHei", "Yu Gothic UI", "Malgun Gothic", sans-serif; }
.st-wait { padding:0; border:2px dashed rgba(255,255,255,0.7); }
.st-cut::after { content:'…'; position:absolute; left:0; right:0; bottom:0; padding:0 4px; text-align:right; font-weight:700;
  background:linear-gradient(transparent, var(--st-bg) 60%); }
`;

// 该块向下可扩展的边界(CSS 像素)：正下方最近一块的上边；下方无其他块时为页面下边
function floorOf(block: Block, sheet: Sheet): number {
  const below = sheet.blocks.filter(b => b !== block && b.y >= block.y + block.height && b.x < block.x + block.width && b.x + b.width > block.x);
  return Math.min(sheet.height, ...below.map(b => b.y));
}

// 绘制一块；有译文时取可容纳的最大字号；最小字号仍无法容纳时向下扩展该块，并在扩展后的高度内重新确定字号，
// 仍无法容纳时在下边界截断，末尾显示省略号
function place(root: HTMLElement, block: Block, sheet: Sheet): void {
  const box = document.createElement('div');
  box.className = block.text === null ? 'st-block st-wait' : 'st-block';
  Object.assign(box.style, { left: `${block.x}px`, top: `${block.y}px`, width: `${block.width}px`, height: `${block.height}px` });
  root.append(box);
  if (block.text === null) return;
  const bg = withOpacity(block.bg, sheet.backdrop);
  box.style.background = bg;
  box.style.color = block.fg;
  box.style.textAlign = block.align;
  box.textContent = block.text;
  const fits = (px: number): boolean => {
    box.style.fontSize = `${px}px`;
    return box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth;
  };
  const largest = Math.max(FONT_MIN, Math.round(block.line * FONT_SHARE));
  if (fits(fitSize(fits, FONT_MIN, largest))) return;
  box.style.height = `${Math.max(block.height, floorOf(block, sheet) - block.y)}px`;
  if (fits(fitSize(fits, FONT_MIN, largest))) return;
  box.style.setProperty('--st-bg', bg);
  box.classList.add('st-cut');
}

export default {
  name: 'yanuo.screen-translate',
  apply(ctx: CanvasContext): void {
    ctx.effect(() => ctx.slot.mount(el => {
      const style = document.createElement('style');
      style.textContent = CSS;
      const root = document.createElement('div');
      root.className = 'st-sheet';
      el.append(style, root);

      let rev: number | null = null;   // 当前绘制的版本；尚未绘制时为 null
      // 等待两个动画帧(本版画面已提交)后发送回执：所绘版本及此时的页面宽高
      const acknowledge = (): void => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (rev !== null) ctx.bus.send(DRAWN, { rev, width: window.innerWidth, height: window.innerHeight });
        }));
      };
      const off = ctx.bus.on(SHEET, raw => {
        const sheet = readSheet(raw);
        if (!sheet) return ctx.log('the translation page got content it cannot read', 'error');
        rev = sheet.rev;
        root.replaceChildren();
        for (const block of sheet.blocks) place(root, block, sheet);
        acknowledge();
      });
      // 页面宽高变化：各块位置不随宽高变化，重新发送回执
      const resized = (): void => { if (rev !== null) acknowledge(); };
      window.addEventListener('resize', resized);
      ctx.bus.send(SHEET_READY);
      return () => {
        off();
        window.removeEventListener('resize', resized);
      };
    }));
  },
};
