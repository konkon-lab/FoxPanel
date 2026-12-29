// 按键渲染(运行于键盘面板页面)：提供 keys 服务。mount 校验布局 JSON 并画进布局组件的插槽(不合格时插槽里显示原因并记日志)；
// langKey 为语言键按下时的处理：已启用的语言有两种时切换到另一种，多于两种时开或关语言面板(弹层，从按下的那个键上方弹出)。
// 语言面板整页只有一个，按布局 JSON 画的键盘和自己画键的布局组件的语言键都用它。
// voiceFloat 在空格键的元素里挂上按住说话的浮窗，自己画键的布局组件的空格键用它。

import { watch } from 'vue';
import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { langKeyAction } from './lang-key.ts';
import { parseLayout } from './layout.ts';
import { mountVue, overlayWhile } from '../../_shared/vue.ts';
import { ui } from './ui.ts';
import Keys from './Keys.vue';
import LangPicker from './LangPicker.vue';
import VoiceFloat from '../../_shared/VoiceFloat.vue';

const PICKER_GAP_PX = 8;   // 语言面板底边到语言键上沿的距离(像素)

// 把键区画进布局组件 part 的插槽，返回卸载函数；键区里的键盘状态、文案取自本组件的上下文 own，langKey 是语言键按下时做的事
function mount(own: PageContext, langKey: (key: HTMLElement) => void, part: PageContext, raw: unknown): () => void {
  const r = parseLayout(raw);
  if (!r.ok) {
    part.log(`layout is invalid: ${r.errors.join('; ')}`, 'error');
    return part.slot.mount(el => {
      const p = document.createElement('p');
      p.className = 'fox-notice';
      p.textContent = r.errors[0] ?? '';
      el.append(p);
      return () => p.remove();
    });
  }
  const layout = r.layout;
  return part.slot.mount(el => mountVue(own, el, Keys, { layout, langKey }));
}

export default {
  name: 'yanuo.keys',
  inject: ['kb', 'overlay', 'i18n'],
  apply(ctx: PageContext) {
    // 语言面板：ui.langAnchor 不为 null 期间打开；点击面板外部时关闭；已启用的语言不多于两种时收起
    const close = (): void => { ui.langAnchor = null; };
    ctx.effect(() => overlayWhile(ctx, () => ui.langAnchor !== null, LangPicker, {}, () => ({ anchor: ui.langAnchor }), close));
    ctx.effect(() => watch(() => ctx.kb.state.packs.length, n => { if (n <= 2) close(); }));

    const langKey = (key: HTMLElement): void => {
      const action = langKeyAction(ctx.kb.state.packs, ctx.kb.pack.id, ui.langAnchor !== null);
      if (action?.kind === 'switch') return ctx.kb.act({ kind: 'lang', lang: action.lang });
      if (!action) return;
      if (!action.open) return close();
      // 左边对齐按下的语言键，从它上方弹出
      const { left, top } = key.getBoundingClientRect();
      ui.langAnchor = { left, bottom: window.innerHeight - top + PICKER_GAP_PX };
    };
    // 按住说话的浮窗：挂在空格键里新建的元素上，卸载时连同该元素移除
    const voiceFloat = (key: HTMLElement): (() => void) => {
      const host = document.createElement('div');
      key.append(host);
      const unmount = mountVue(ctx, host, VoiceFloat);
      return () => {
        unmount();
        host.remove();
      };
    };
    ctx.provide('keys', { mount: (part: PageContext, raw: unknown) => mount(ctx, langKey, part, raw), langKey, voiceFloat });
  },
};
