// 常用语侧栏页：一页按钮，点一下把一句常用语插进输入框；设置 send 开着时接着发送。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';

// 设置里的常用语表格 → 各行的文字；空的不要
function phrasesOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row: unknown) => (isObject(row) && typeof row['text'] === 'string' && row['text'] ? [row['text']] : []));
}

export default {
  name: 'yanuo.side-phrases',
  inject: ['kb'],
  apply(ctx: PageContext) {
    const phrases = phrasesOf(ctx.config['phrases']);
    const send = ctx.config['send'] === true;
    ctx.effect(() => ctx.slot.mount(el => {
      const box = document.createElement('div');
      box.className = 'card';
      box.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:10px;overflow-y:auto';
      for (const text of phrases) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'key';
        b.textContent = text;
        b.title = text;
        b.style.cssText = 'flex:0 0 auto;min-height:40px;padding:0 12px;text-align:left;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
        // 这一列能滚动：按住拖动是滚，所以按钮在 click 时才插入(拖动之后宿主不发 click)
        b.addEventListener('click', () => {
          ctx.kb.act({ kind: 'text', text });
          if (send) ctx.kb.act({ kind: 'send' });
        });
        box.append(b);
      }
      el.append(box);
      return () => box.remove();
    }));
  },
};
