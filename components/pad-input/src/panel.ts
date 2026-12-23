// 手柄输入面板的根组件：显示方仅在手柄输入期间显示此页(切分为按键牌、轮盘、输入栏)，手柄的按键和右摇杆经 ctx.panel.onSignal 传入，收窄后使用。
// 语言的切换由主进程部分执行，此处仅通知显示状态；规则在 flow.ts，画面在 view.ts。

import { shallowRef, watch, watchEffect } from 'vue';
import type { CandidateItem, PageContext } from '@konkon-lab/foxpanel-sdk';
import { readPad } from '../../_shared/pad.ts';
import { errorText } from '../../_shared/util.ts';
import { ASK, SHOWN } from './channels.ts';
import { composing, FLOW, needed, padInput, sceneOf, t9Of, type Flow, type KbView } from './flow.ts';
import { hostOf } from './state.ts';
import { mountView } from './view.ts';

const SLICE = 30;   // 一次续取的候选数

// 续取的候选：接在键盘状态的候选之后；next = 继续续取时使用的位置
interface Extra {
  base: readonly CandidateItem[];   // 续取时键盘状态中的候选；候选更换后本次续取的结果失效
  items: CandidateItem[];
  next: number | null;
}

export default {
  name: 'yanuo.pad-input',
  inject: ['kb', 'i18n'],
  apply(ctx: PageContext) {
    const { kb } = ctx;
    const hints = ctx.config['hints'] !== false;
    // 显示方的状态：已连接手柄的种类决定面键的名称
    const panels = ctx.relay.use('panels');

    ctx.effect(() => ctx.slot.mount(el => {
      const draw = mountView(el, t => ctx.i18n.text(t));
      const flow = shallowRef<Flow>(FLOW);
      const extra = shallowRef<Extra | null>(null);
      let fetching = false;

      // 输入法的当前状态：候选为键盘状态中的候选加上续取的候选
      const view = (): KbView => {
        const s = kb.state;
        const more = extra.value?.base === s.candidates ? extra.value : null;
        return {
          ready: s.ready, composition: s.composition, text: s.text,
          candidates: more ? [...s.candidates, ...more.items] : s.candidates,
          more: (more ? more.next : s.candidatesNext) !== null,
        };
      };

      // 当前批次所需的候选不足时续取
      const fill = (): void => {
        const s = kb.state;
        const now = view();
        if (fetching || !composing(now) || now.candidates.length >= needed(flow.value.batch)) return;
        const kept = extra.value?.base === s.candidates ? extra.value : null;
        const after = kept ? kept.next : s.candidatesNext;
        if (after === null) return;
        fetching = true;
        const base = s.candidates;
        // 续取失败、续取位置未前进时不再续取这一批候选
        void kb.candidateSlice(after, SLICE).catch((e: unknown) => {
          ctx.log(`candidates: ${errorText(e)}`, 'warn');
          return { items: [], next: null };
        }).then(slice => {
          if (kb.state.candidates !== base) return;
          extra.value = { base, items: [...kept?.items ?? [], ...slice.items], next: slice.next === after ? null : slice.next };
        }).finally(() => {
          fetching = false;
          fill();
        });
      };

      const stopDraw = watchEffect(() => {
        draw(sceneOf(flow.value, view(), hints, t9Of(kb.state.packs, kb.state.lang) !== null, hostOf(panels.state).controller));
        fill();
      });

      const stopPad = ctx.panel.onSignal(raw => {
        const e = readPad(raw);
        if (!e) return;
        const step = padInput(flow.value, view(), e);
        flow.value = step.flow;
        for (const a of step.acts) kb.act(a);
      });

      // 显示、隐藏时重置状态，并通知主进程部分切换语言；页面加载时同样通知一次(重载可能发生在手柄输入期间)
      const tell = (): void => ctx.bus.send(SHOWN, ctx.panel.visible);
      const stopShow = watch(() => ctx.panel.visible, () => {
        flow.value = FLOW;
        tell();
      }, { immediate: true });
      const stopAsk = ctx.bus.on(ASK, tell);

      return () => {
        stopDraw();
        stopPad();
        stopShow();
        stopAsk();
      };
    }));
  },
};
