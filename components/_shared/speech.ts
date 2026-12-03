// 语音合成组件定的远程服务 synthesizer 的提供侧：登记、发布状态，收到的文字收窄后交给组件自己的合成函数。
// 只收主进程组件发的调用。清单的 provides 里要写 synthesizer。

import type { MainContext, Serving, SynthesizedAudio, SynthesizerState } from '@konkon-lab/foxpanel-sdk';
import { fromProcess, PROCESS_ONLY } from './ime-services.ts';

// 登记成合成服务：synthesize 返回合成好的音频，出错时抛出异常；页面发的调用、不是文字的参数按失败回
export function serveSynthesizer(ctx: MainContext, synthesize: (text: string) => Promise<SynthesizedAudio>): Serving<SynthesizerState> {
  const serving = ctx.relay.serve('synthesizer', {
    synthesize(caller, text) {
      if (!fromProcess(caller)) throw new Error(PROCESS_ONLY);
      if (typeof text !== 'string') throw new Error('参数不对');
      return synthesize(text);
    },
  });
  serving.publish({});
  return serving;
}
