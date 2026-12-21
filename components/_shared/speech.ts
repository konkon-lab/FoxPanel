// 合成服务的约定(平台的能力约定，远程服务 synthesizer)的提供侧：登记、发布状态，收到的文字收窄后交由组件自身的合成函数处理。
// 仅接受主进程组件的调用；清单的 provides 须声明 synthesizer。

import type { MainContext, Serving, SynthesizedAudio, SynthesizerState } from '@konkon-lab/foxpanel-sdk';
import { fromProcess, PROCESS_ONLY } from './ime-services.ts';

// 登记成合成服务：synthesize 返回合成好的音频，出错时抛出异常；页面发起的调用或非文本参数均返回失败
export function serveSynthesizer(ctx: MainContext, synthesize: (text: string) => Promise<SynthesizedAudio>): Serving<SynthesizerState> {
  const serving = ctx.relay.serve('synthesizer', {
    synthesize(caller, text) {
      if (!fromProcess(caller)) throw new Error(PROCESS_ONLY);
      if (typeof text !== 'string') throw new Error('参数无效');
      return synthesize(text);
    },
  });
  serving.publish({});
  return serving;
}
