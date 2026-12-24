// 用量组件的主窗口部分：接收主进程推送的账本，提供 usage 服务(响应式账本)；在组件详情中添加「用量」一节，在仪表盘中添加今日费用、
// 近 RECENT_DAYS 天、本月费用三张卡片。

import type { WindowContext, WindowUsageService } from '@konkon-lab/foxpanel-sdk';
import { store } from '@konkon-lab/foxpanel-window';
import { dayOf, isObject } from '../../_shared/util.ts';
import { defineAll } from '../../_shared/window/i18n.ts';
import { logInvalid } from '../../_shared/window/invalid-data.ts';
import { addSections } from '../../_shared/window/sections.ts';
import { parseBook } from './book.ts';
import { BOOK, GET } from './channels.ts';
import { invalidDecls } from './decl.ts';
import { messages } from './i18n.ts';
import { ledger, today } from './state.ts';
import UsageSection from './UsageSection.vue';
import CostToday from './CostToday.vue';
import CostBars from './CostBars.vue';
import CostMonth from './CostMonth.vue';

const DAY_CHECK_MS = 60_000;   // 检查日期是否变化的间隔(毫秒)

export default {
  name: 'yanuo.usage',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    ctx.bus.on(BOOK, book => {
      if (isObject(book)) ledger.book = parseBook(book);
    });
    // 跨过零点时更新「今天」，卡片随之重新计算
    ctx.effect(() => {
      const timer = setInterval(() => {
        const now = new Date();
        if (dayOf(now) !== dayOf(today.value)) today.value = now;
      }, DAY_CHECK_MS);
      return () => clearInterval(timer);
    });
    const usage: WindowUsageService = {
      get book() {
        return ledger.book;
      },
    };
    ctx.provide('usage', usage);
    ctx.bus.send(GET);
    logInvalid(ctx, 'usage declaration', () => invalidDecls(store.comps.rows));
    addSections(ctx, { component: UsageSection, order: 0 });
    ctx.inject(['dashboard'], inner => {
      const sub = inner as WindowContext;
      const { cards } = sub.dashboard;
      sub.window.add(cards, { component: CostToday, area: 'left', order: 0 });
      sub.window.add(cards, { component: CostBars, area: 'left', order: 10 });
      sub.window.add(cards, { component: CostMonth, area: 'right', order: 0 });
    });
  },
};
