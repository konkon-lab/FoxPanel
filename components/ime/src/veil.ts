// 当前语言的输入引擎不能用时的提示(弹层)，文字随界面语言变化。
// 部署中：遮罩整页，遮挡下方按键；无法使用：页面顶部显示一条提示，不遮挡点击，仍可切换语言。

import type { KeyboardStatus, PageContext } from '@konkon-lab/foxpanel-sdk';
import { watch, watchEffect } from 'vue';
import { TEXT } from './words.ts';

// 提示的样式
const STYLES = {
  // 铺满弹层，半透明的面板底色，文字居中
  deploying: {
    width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'color-mix(in srgb, var(--panel) 70%, transparent)', color: 'var(--sub)', fontSize: '18px',
  },
  // 位于顶部(经典外壳的候选栏处)，水平居中
  failed: {
    boxSizing: 'border-box', width: 'fit-content', maxWidth: 'calc(100% - 32px)', margin: '16px auto 0', padding: '6px 16px',
    border: '1px solid var(--edge)', borderRadius: '6px', background: 'var(--surface)', color: 'var(--text)', fontSize: '16px', lineHeight: '1.4',
  },
} as const;

// 随 status 显示对应的提示(调用时已不能用则立即显示)；返回停止函数(同时关闭提示)
export function statusNotice(ctx: Pick<PageContext, 'overlay' | 'i18n'>, status: () => KeyboardStatus): () => void {
  let close: (() => void) | null = null;
  const shut = (): void => {
    close?.();
    close = null;
  };
  const stop = watch(status, now => {
    shut();
    if (now === 'ready') return;
    close = ctx.overlay.open(layer => {
      if (now === 'failed') layer.style.pointerEvents = 'none';
      const box = document.createElement('div');
      box.className = `ime-${now}`;
      Object.assign(box.style, STYLES[now]);
      const follow = watchEffect(() => { box.textContent = (TEXT[ctx.i18n.locale] ?? TEXT['zh-Hans'])[now]; });
      layer.append(box);
      return follow;
    }, { dismiss: false });
  }, { immediate: true, flush: 'sync' });
  return () => {
    stop();
    shut();
  };
}
