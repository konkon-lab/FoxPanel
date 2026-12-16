// 手柄输入组件的主进程部分：读取显示方(远程服务 panels)的连接状态和手柄种类并推送给主窗口部分；
// 主窗口部分请求打开手柄按键绑定界面时转交给显示方；进入、退出手柄输入时切换输入法的语言(规则见 lang.ts)。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';
import { ASK, BINDINGS, GET, SHOWN, STATE } from './channels.ts';
import { langStep, type LangState } from './lang.ts';
import { hostOf } from './state.ts';

const KEPT_KEY = 'previousLang';   // 组件数据中的键：退出手柄输入后切回的语言
const ANSWER_MS = 3000;            // 加载后等待面板页面答复显示状态的时长(毫秒)

// 随手柄输入面板的显示和隐藏切换语言
function followShown(ctx: MainContext): void {
  const kb = ctx.relay.use('keyboard');
  let shown: boolean | null = null;     // 面板正在显示；页面答复之前为 null
  let state: LangState | null = null;   // 读出组件数据之前为 null
  const step = (): void => {
    if (!state || shown === null) return;
    const was = state.kept;
    const next = langStep({ ...state, shown }, kb.state);
    state = next.state;
    const { kept } = state;
    if (kept !== was) {
      (kept === null ? ctx.storage.delete(KEPT_KEY) : ctx.storage.set(KEPT_KEY, kept))
        .catch((e: unknown) => ctx.log(`cannot save the previous language: ${errorText(e)}`, 'warn'));
    }
    if (next.lang !== null) kb.tell('act', { kind: 'lang', lang: next.lang });
  };
  kb.watch(step);
  ctx.bus.on(SHOWN, on => {
    shown = on === true;
    step();
  });
  ctx.bus.send(ASK);
  // 没有页面答复(未连接 SteamVR)：视为未显示，切回上次未能切回的语言
  ctx.effect(() => {
    const timer = setTimeout(() => {
      shown ??= false;
      step();
    }, ANSWER_MS);
    return () => clearTimeout(timer);
  });
  const start = (kept: unknown): void => {
    state = { shown: shown === true, entered: false, kept: typeof kept === 'string' ? kept : null };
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
    const push = (): void => ctx.bus.send(STATE, hostOf(panels.state));
    panels.watch(push);
    ctx.bus.on(GET, push);
    ctx.bus.on(BINDINGS, () => panels.tell('bindings'));
    push();
    followShown(ctx);
  },
};
