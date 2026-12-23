// 主窗口外壳：顶栏、侧栏、内容区、状态栏铺满窗口(插槽 layout)；侧栏的收起状态读出后才登记，首次显示即为保存的样子。

import type { WindowContext } from '@konkon-lab/foxpanel-sdk';
import { defineAll } from '../../_shared/window/i18n.ts';
import { keepCollapsed } from './collapsed.ts';
import { messages } from './i18n.ts';
import Layout from './Layout.vue';

export default {
  name: 'yanuo.window-shell',
  async apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    await keepCollapsed(ctx);
    ctx.window.slot({ type: 'layout', component: Layout });
  },
};
