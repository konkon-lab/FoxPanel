// 翻译服务的约定(平台的能力约定，远程服务 translator)的提供侧：登记、发布状态，收到的文字、目标语言和提示词收窄后交由组件自身的翻译函数处理。
// 仅接受主进程组件的调用；清单的 provides 须声明 translator。

import type { MainContext, Serving, TranslatorState } from '@konkon-lab/foxpanel-sdk';
import { fromProcess, PROCESS_ONLY } from './ime-services.ts';

// 一个翻译服务的实现
export interface TranslatorImpl {
  prompt: boolean;   // 发布至状态：是否支持提示词
  // 把 text 翻译成 target(语言标签)并返回译文，出错时抛出异常；prompt 是去掉了首尾空白的提示词，空串 = 没有
  translate(text: string, target: string, prompt: string): string | Promise<string>;
}

// 登记成翻译服务并发布状态；页面发起的调用或非文本参数均返回失败
export function serveTranslator(ctx: MainContext, impl: TranslatorImpl): Serving<TranslatorState> {
  const serving = ctx.relay.serve('translator', {
    translate(caller, text, target, prompt) {
      if (!fromProcess(caller)) throw new Error(PROCESS_ONLY);
      if (typeof text !== 'string' || typeof target !== 'string' || typeof prompt !== 'string') throw new Error('参数无效');
      return impl.translate(text, target, prompt.trim());
    },
  });
  serving.publish({ prompt: impl.prompt });
  return serving;
}
