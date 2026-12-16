// 截图翻译(主窗口部分)：往本组件的详情里、设置各节的前面放「模型文件」「提示词」两节(插槽 component-details)。
// 状态来自主进程部分，操作也发给它；设置在组件详情里改。

import type { WindowContext } from '@konkon-lab/foxpanel-sdk';
import { defineAll } from '../../_shared/window/i18n.ts';
import { messages } from './i18n.ts';
import { connect } from './view.ts';
import ModelSection from './ModelSection.vue';
import PromptSection from './PromptSection.vue';

export default {
  name: 'yanuo.screen-translate',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    ctx.window.slot({ type: 'component-details', component: ModelSection, order: -20 });
    ctx.window.slot({ type: 'component-details', component: PromptSection, order: -10 });
    connect(ctx.bus);
  },
};
