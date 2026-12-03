// 听写组件跟随 VRChat 静音键：取消静音开始听写，静音停止，发的是和听写按钮一样的「听写」操作。

import type { KeyboardCalls, KeyboardState, MainContext, Remote } from '@konkon-lab/foxpanel-sdk';

const MUTE = '/avatar/parameters/MuteSelf';   // VRChat 的静音状态(OSC 地址)：true / 1 = 静音

// 有 osc 服务时才订阅。只有听写按钮交给的那个输入源(组件顺序最前的)跟着动；键盘没有状态时不动
export function followMute(ctx: MainContext, kb: Remote<KeyboardState, KeyboardCalls>): void {
  ctx.inject(['osc'], inner => {
    const sub = inner as MainContext;
    sub.effect(() => sub.osc.on(MUTE, value => {
      if (ctx.app.info.inputs[0] !== ctx.id) return;
      const muted = value === true || value === 1;
      if (muted === kb.state?.dictating) kb.tell('act', { kind: 'dictate' });
    }));
  });
}
