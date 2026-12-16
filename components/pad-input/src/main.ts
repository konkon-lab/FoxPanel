// 手柄输入组件的主进程部分：读取显示方(远程服务 panels)的连接状态和手柄种类并推送给主窗口部分；
// 主窗口部分请求打开手柄按键绑定界面时转交给显示方。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { BINDINGS, GET, STATE } from './channels.ts';
import { hostOf } from './state.ts';

export default {
  name: 'yanuo.pad-input',
  apply(ctx: MainContext) {
    const panels = ctx.relay.use('panels');
    const push = (): void => ctx.bus.send(STATE, hostOf(panels.state));
    panels.watch(push);
    ctx.bus.on(GET, push);
    ctx.bus.on(BINDINGS, () => panels.tell('bindings'));
    push();
  },
};
