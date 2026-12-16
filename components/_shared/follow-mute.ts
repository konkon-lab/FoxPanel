// 语音输入组件跟随 VRChat 静音键：取消静音开始语音输入，静音停止，发送与语音输入按钮相同的操作(dictate)。

import type { KeyboardCalls, KeyboardState, MainContext, Remote } from '@konkon-lab/foxpanel-sdk';

const MUTE = '/avatar/parameters/MuteSelf';   // VRChat 的静音状态(OSC 地址)：true / 1 = 静音

// 有 osc 服务时才订阅。仅在 active() 为真时响应：本组件的语音输入登记生效(即启用的语音输入提供者中组件顺序最前者)，
// 登记可能注销后重新登记，因此每次收到静音状态时重新判断；键盘没有状态时不动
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
