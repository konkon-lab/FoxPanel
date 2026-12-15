// 翻译组件定的远程服务 translator 的提供侧：登记、发布状态，收到的文字、目标语言和提示词收窄后交给组件自己的翻译函数。
// 只收主进程组件发的调用。清单的 provides 里要写 translator。

import type { MainContext, Serving, TranslatorState } from '@konkon-lab/foxpanel-sdk';
import { fromProcess, PROCESS_ONLY } from './ime-services.ts';

// 一个翻译服务的实现
export interface TranslatorImpl {
  prompt: boolean;   // 发布进状态：提示词用不用得上
  // 把 text 翻译成 target(语言标签)并返回译文，出错时抛出异常；prompt 是去掉了首尾空白的提示词，空串 = 没有
  translate(text: string, target: string, prompt: string): string | Promise<string>;
}

// 登记成翻译服务并发布状态；页面发的调用、不是文字的参数按失败回
export function serveTranslator(ctx: MainContext, impl: TranslatorImpl): Serving<TranslatorState> {
  const serving = ctx.relay.serve('translator', {
    translate(caller, text, target, prompt) {
      if (!fromProcess(caller)) throw new Error(PROCESS_ONLY);
      if (typeof text !== 'string' || typeof target !== 'string' || typeof prompt !== 'string') throw new Error('参数不对');
      return impl.translate(text, target, prompt.trim());
    },
  });
  serving.publish({ prompt: impl.prompt });
  return serving;
}
