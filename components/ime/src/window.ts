// 输入法组件的主窗口部分：读取主进程部分发布的语言信息，并在语言组件详情中添加「基础设置」一节(输入模式、搜狗词库导入)。

import type { WindowContext } from '@konkon-lab/foxpanel-sdk';
import { defineAll } from '../../_shared/window/i18n.ts';
import { addSections } from '../../_shared/window/sections.ts';
import { parseSogouResult, SOGOU_DONE } from './channels.ts';
import { messages, t } from './i18n.ts';
import { connect, sogou } from './state.ts';
import LangSection from './LangSection.vue';

export default {
  name: 'yanuo.ime',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    connect(ctx);
    ctx.effect(() => ctx.bus.on(SOGOU_DONE, v => {
      const r = parseSogouResult(v);
      if (!r) return;
      sogou.importing = false;
      sogou.message = r.ok ? t('ime.sogouDone', { n: r.count.toLocaleString() }) : r.error;
    }));
    // 运行日志(-100)之后、组件自己的配置之前
    addSections(ctx, { component: LangSection, order: -50 });
  },
};
