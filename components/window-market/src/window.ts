// 主窗口页面「市场」：注册侧栏入口和页面，提供 market 服务(打开市场页)，在本组件的详情里添加组件来源和安装脚本两项设置。

import { Store } from '@lucide/vue';
import type { WindowContext, WindowMarketService } from '@konkon-lab/foxpanel-sdk';
import { openPage } from '@konkon-lab/foxpanel-window';
import { holdComponents } from '../../_shared/window/components-service.ts';
import { defineAll, textFrom } from '../../_shared/window/i18n.ts';
import { addSections } from '../../_shared/window/sections.ts';
import { messages } from './i18n.ts';
import own from './locales.ts';
import MarketPage from './MarketPage.vue';
import SourceSection from './SourceSection.vue';

const PAGE = 'market';
const service: WindowMarketService = { open: () => openPage(PAGE) };

export default {
  name: 'yanuo.window-market',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    ctx.provide('market', service);
    ctx.window.page({ id: PAGE, title: textFrom(own, 'mk.title'), icon: Store, component: MarketPage, order: 1.5 });
    ctx.inject(['components'], inner => holdComponents(inner as WindowContext));
    addSections(ctx, { component: SourceSection, order: 0 });
  },
};
