// 按键渲染(跑在键盘面板的页面里)：提供 keys 服务。mount 校验布局 JSON 并画进布局组件的插槽(不合格时插槽里显示原因并记日志)；
// langKey 是语言键按下时做的事：开着的语言有两种时换成另一种，多于两种时开或关语言面板(弹层，从按下的那个键上方弹出)。
// 语言面板整页只有一个，按布局 JSON 画的键盘和自己画键的布局组件的语言键都用它。

import { watch } from 'vue';
import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { langKeyAction } from './lang-key.ts';
import { parseLayout } from './layout.ts';
import { mountVue, overlayWhile } from '../../_shared/vue.ts';
import { ui } from './ui.ts';
import Keys from './Keys.vue';
import LangPicker from './LangPicker.vue';

const PICKER_GAP_PX = 8;   // 语言面板底边到语言键上沿的距离(像素)

// 在布局组件的上下文里画键区，返回卸载函数
function mount(ctx: PageContext, raw: unknown): () => void {
  const r = parseLayout(raw);
  if (!r.ok) {
    ctx.log(`layout is invalid: ${r.errors.join('; ')}`, 'error');
    return ctx.slot.mount(el => {
      const p = document.createElement('p');
      p.className = 'fox-notice';
      p.textContent = r.errors[0] ?? '';
      el.append(p);
      return () => p.remove();
    });
  }
  const layout = r.layout;
  return ctx.slot.mount(el => mountVue(ctx, el, Keys, { layout }));
}

export default {
  name: 'yanuo.keys',
  inject: ['kb', 'overlay', 'i18n'],
  apply(ctx: PageContext) {
    // 语言面板：左边对齐按下的那个语言键，从它上方弹出；点面板外面关掉，开着的语言不多于两种时收起
    let pressed: HTMLElement | null = null;
    ctx.effect(() => overlayWhile(ctx, () => ui.langOpen, LangPicker, {}, () => {
      const key = pressed?.getBoundingClientRect();
      return key ? { anchor: { left: key.left, bottom: window.innerHeight - key.top + PICKER_GAP_PX } } : null;
    }, () => { ui.langOpen = false; }));
    ctx.effect(() => watch(() => ctx.kb.state.packs.length, n => { if (n <= 2) ui.langOpen = false; }));

    const langKey = (key: HTMLElement): void => {
      const action = langKeyAction(ctx.kb.state.packs, ctx.kb.pack.id, ui.langOpen);
      if (action?.kind === 'switch') return ctx.kb.act({ kind: 'lang', lang: action.lang });
      if (!action) return;
      pressed = key;
      ui.langOpen = action.open;
    };
    ctx.provide('keys', { mount, langKey });
  },
};
