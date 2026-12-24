// 手柄输入组件的主进程部分：读取显示方(远程服务 panels)的连接状态和手柄种类，经 ctx.state 发布给主窗口部分；
// 主窗口部分请求打开手柄按键绑定界面时转交给显示方；进入、退出手柄输入时切换输入法的语言(规则见 lang.ts)。

import type { MainContext, PanelsCalls, PanelsState, Remote } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import { BINDINGS } from './channels.ts';
import { langStep, type LangState } from './lang.ts';
import { hostOf, inPad } from './state.ts';

const KEPT_KEY = 'previousLang';   // 组件数据中的键：退出手柄输入后切回的语言

// 随手柄输入的进入和退出切换语言。是否处于手柄输入取自显示方发布的状态。
// 宿主按次序处理本组件的请求，订阅 panels 时立即回复当前状态：订阅在读取组件数据之前发出，读出数据时该状态已送达
function followPad(ctx: MainContext, panels: Remote<PanelsState, PanelsCalls>): void {
  const kb = ctx.relay.use('keyboard');
  let state: LangState | null = null;   // 读出组件数据之前为 null，不切换
  const step = (): void => {
    if (!state) return;
    const was = state.kept;
    const next = langStep(state, inPad(panels.state, ctx.id), kb.state);
    state = next.state;
    const { kept } = state;
    if (kept !== was) {
      (kept === null ? ctx.storage.delete(KEPT_KEY) : ctx.storage.set(KEPT_KEY, kept))
        .catch((e: unknown) => ctx.log(`cannot save the previous language: ${errorText(e)}`, 'warn'));
    }
    if (next.lang !== null) kb.tell('act', { kind: 'lang', lang: next.lang });
  };
  kb.watch(step);
  panels.watch(step);
  const start = (kept: unknown): void => {
    state = { entered: false, kept: typeof kept === 'string' ? kept : null };
    step();
  };
  ctx.storage.get(KEPT_KEY).then(start, (e: unknown) => {
    ctx.log(`cannot read the previous language: ${errorText(e)}`, 'warn');
    start(null);
  });
}

export default {
  name: 'yanuo.pad-input',
  apply(ctx: MainContext) {
    const panels = ctx.relay.use('panels');
    const push = (): void => ctx.state.set(hostOf(panels.state));
    panels.watch(push);
    ctx.bus.on(BINDINGS, () => panels.tell('bindings'));
    push();
    followPad(ctx, panels);
  },
};
