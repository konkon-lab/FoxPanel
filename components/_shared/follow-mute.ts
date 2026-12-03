// 语音输入组件跟随 VRChat 静音键：取消静音开始语音输入，静音停止，发的是和语音输入按钮一样的操作(dictate)。

import type { KeyboardCalls, KeyboardState, MainContext, Remote } from '@konkon-lab/foxpanel-sdk';

const MUTE = '/avatar/parameters/MuteSelf';   // VRChat 的静音状态(OSC 地址)：true / 1 = 静音

// 有 osc 服务时才订阅。只在 active() 为真时跟着动：本组件的语音输入登记生效着(本组件是开着的语音输入提供者里组件顺序最前的那个)，
// 登记会撤掉再登记，每次收到静音状态时问一遍；键盘没有状态时不动
export function followMute(ctx: MainContext, kb: Remote<KeyboardState, KeyboardCalls>, active: () => boolean): void {
  ctx.inject(['osc'], inner => {
    const sub = inner as MainContext;
    sub.effect(() => sub.osc.on(MUTE, value => {
      if (!active()) return;
      const muted = value === true || value === 1;
      if (muted === kb.state?.dictating) kb.tell('act', { kind: 'dictate' });
    }));
  });
}
