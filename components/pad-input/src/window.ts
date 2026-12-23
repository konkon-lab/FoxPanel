// 手柄输入组件的主窗口部分：在本组件的详情中添加「按键」一节：双手的按键对照表、摇杆的用法、
// 打开 SteamVR 的按键绑定界面；手柄为 Vive 时在该节开头说明无法使用。显示方的状态来自主进程部分。

import type { WindowContext } from '@konkon-lab/foxpanel-sdk';
import { defineAll } from '../../_shared/window/i18n.ts';
import { addSections } from '../../_shared/window/sections.ts';
import { connect } from './host.ts';
import { messages } from './i18n.ts';
import KeysSection from './KeysSection.vue';

export default {
  name: 'yanuo.pad-input',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    addSections(ctx, { component: KeysSection, order: 10 });
    connect(ctx);
  },
};
