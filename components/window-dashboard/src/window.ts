// 主窗口页面「仪表盘」：注册侧栏入口和页面，提供 dashboard 服务(别的组件放卡片的登记表)，读标语的句子。

import { Gauge } from '@lucide/vue';
import type { WindowContext, WindowDashboardService } from '@konkon-lab/foxpanel-sdk';
import { store } from '@konkon-lab/foxpanel-window';
import { holdComponents } from '../../_shared/window/components-service.ts';
import { errorText } from '../../_shared/util.ts';
import { defineAll } from '../../_shared/window/i18n.ts';
import { logInvalid } from '../../_shared/window/invalid-data.ts';
import { cards } from './cards.ts';
import { messages } from './i18n.ts';
import { invalidCards } from './setting-cards.ts';
import { loadTips } from './tips.ts';
import HomePage from './HomePage.vue';

const TIPS_FILE = 'tips.jsonl';   // 标语的句子，在组件包的根目录；地址里用变量，构建时不当成资源打包
const service: WindowDashboardService = { cards };

export default {
  name: 'yanuo.window-dashboard',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    ctx.provide('dashboard', service);
    ctx.inject(['components'], inner => holdComponents(inner as WindowContext));
    logInvalid(ctx, 'dashboard card', () => invalidCards(store.comps.rows));
    loadTips(new URL(TIPS_FILE, import.meta.url)).catch((e: unknown) => { ctx.log(`${TIPS_FILE}: ${errorText(e)}`, 'error'); });
    ctx.window.page({ id: 'home', title: { 'zh-Hans': '仪表盘', 'zh-Hant': '儀表板', ja: 'ダッシュボード', en: 'Dashboard', ko: '대시보드' }, icon: Gauge, component: HomePage, order: 0 });
  },
};
