// 候选栏：一行候选 + 展开按钮；展开后在弹层里盖住外壳主体，整页排满候选。没有候选而有联想词时列联想词。
// 候选换了一批回到第一页；PgUp / PgDn(kb/page)翻页：展开时翻一页，否则翻候选栏的一行；翻到头时往后续取。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { computed, reactive, watch } from 'vue';
import { errorText } from '../../_shared/util.ts';
import { mountVue, overlayWhile } from '../../_shared/vue.ts';
import type { ReadCandidates } from './book.ts';
import { bookOf, ui } from './ui.ts';
import Bar from './Bar.vue';
import More from './More.vue';

export default {
  name: 'yanuo.candidates',
  inject: ['kb', 'overlay', 'i18n'],
  apply(ctx: PageContext) {
    const kb = ctx.kb;
    // 续取失败记一行日志，当作取完了
    const read: ReadCandidates = (after, limit) => kb.candidateSlice(after, limit).catch((e: unknown) => {
      ctx.log(`candidates: ${errorText(e)}`, 'warn');
      return { items: [], next: null };
    });
    const book = computed(() => reactive(bookOf(kb.state, read)));
    const props = { currentBook: () => book.value };
    ctx.effect(() => ctx.slot.mount(el => mountVue(ctx, el, Bar, props)));
    ctx.on('kb/page', dir => {
      void book.value.turn(ui.expanded ? book.value.page : book.value.row, dir);
    });
    // 候选和联想词均为空时收起
    ctx.effect(() => watch(() => kb.state.candidates.length || kb.state.predictions.length, count => {
      if (!count) ui.expanded = false;
    }));
    // 展开期间保持弹层打开；点击弹层空白处不关闭(点击展开按钮、选字或候选为空时收起)
    ctx.effect(() => overlayWhile(ctx, () => ui.expanded, More, { cover: 'body', dismiss: false }, () => props));
  },
};
