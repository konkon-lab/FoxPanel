// 输入法组件的页面部分(运行于键盘面板页面)：提供 kb 服务。输入状态读远程服务 keyboard(本组件的主进程部分发布)，操作发给它；
// 输入法未完成部署(或其进程未启动)时遮罩整个页面，当前语言的输入引擎无法使用时显示提示。

import { reactive, toRaw, watch } from 'vue';
import type { KbService, KeyboardAction, KeyboardState, PageContext } from '@konkon-lab/foxpanel-sdk';
import { isIdleKey } from '../../_shared/keyboard.ts';
import { MAX_SLICE } from '../../_shared/keyboard-engine.ts';
import { EMPTY_KEYBOARD } from './empty.ts';
import { NO_MORE } from './engine.ts';
import { readSlice } from './external.ts';
import { statusNotice } from './veil.ts';

export default {
  name: 'yanuo.ime',
  inject: ['overlay', 'i18n'],
  apply(ctx: PageContext) {
    const remote = ctx.relay.use('keyboard');
    // 页面组件获得的状态始终是同一响应式对象：远程服务无状态时内容为空状态，有状态时逐字段同步
    const state = reactive<KeyboardState>({ ...EMPTY_KEYBOARD });
    // 远程服务的状态里内容没变的字段是同一个值：只给换了值的字段赋值，依赖别的字段的计算和渲染不动
    const follow = (next: Readonly<KeyboardState> | null): void => {
      const from: Readonly<KeyboardState> = next ? toRaw(next) : EMPTY_KEYBOARD;
      const current = toRaw(state);
      for (const key of Object.keys(EMPTY_KEYBOARD) as (keyof KeyboardState)[]) {
        if (current[key] !== from[key]) (state as Record<keyof KeyboardState, unknown>)[key] = from[key];
      }
    };
    follow(remote.state);
    ctx.effect(() => remote.watch(next => {
      follow(next);
      ctx.emit('kb/change', state);
    }));

    // 一次按下只有第一个退格、方向键 是新按的，同一次按下中后续到达的为长按连发
    let presses = 0;
    let marked = -1;
    if (typeof document !== 'undefined') {
      const down = (): void => { presses++; };
      ctx.effect(() => {
        document.addEventListener('mousedown', down, true);
        return () => document.removeEventListener('mousedown', down, true);
      });
    }
    const mark = (a: KeyboardAction): KeyboardAction => {
      if (a.kind !== 'key' || !isIdleKey(a.code) || presses === 0) return a;
      const repeat = marked === presses;
      marked = presses;
      return { ...a, repeat };
    };
    const kb: KbService = {
      get state() { return state; },
      get pack() { return state.pack; },
      get mode() { return state.mode; },
      // 提交给宿主后即返回，不等待输入法处理完成；同一页面发出的操作按顺序送达
      act: a => remote.tell('act', mark(a)),
      candidateSlice: async (after, limit = MAX_SLICE) => readSlice(await remote.call('candidateSlice', after, limit)) ?? NO_MORE,
      page: dir => { ctx.emit('kb/page', dir); },
      setOutput: (id, on) => remote.tell('act', { kind: 'output', id, on }),
    };
    ctx.provide('kb', kb);
    // 键区用当前语言的布局：通知面板 layout 插槽当前使用的部件
    ctx.effect(() => watch(() => state.pack.layout, layout => ctx.panel.select('layout', layout || null), { immediate: true }));
    // 面板收起或页面卸载时通知输入法：输入引擎释放所占用的资源
    const hidden = (): void => kb.act({ kind: 'hidden' });
    ctx.effect(() => watch(() => ctx.panel.visible, visible => { if (!visible) hidden(); }));
    ctx.effect(() => hidden);
    // 当前语言的输入引擎不能用时显示提示。切成几块显示的面板上不打开(提示会被各块切开)，由面板自身提示
    if (!ctx.panel.pieced) ctx.effect(() => statusNotice(ctx, () => state.status));
  },
};
