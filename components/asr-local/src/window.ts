// 本地的识别服务(主窗口部分)：往本组件的详情里、设置各节的前面放「模型文件」一节。
// 状态来自主进程部分，操作也发给它；设置在组件详情里改。

import type { WindowContext } from '@konkon-lab/foxpanel-sdk';
import { defineAll } from '../../_shared/window/i18n.ts';
import { addSections } from '../../_shared/window/sections.ts';
import { messages } from './i18n.ts';
import { connect } from './view.ts';
import ModelSection from './ModelSection.vue';

export default {
  name: 'yanuo.asr-local',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    addSections(ctx, { component: ModelSection, order: -20 });
    connect(ctx);
  },
};
