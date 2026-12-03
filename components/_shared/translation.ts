// 翻译组件定的远程服务 translator 的提供侧：登记、发布状态，收到的文字和目标语言收窄后交给组件自己的翻译函数。
// 只收主进程组件发的调用。清单的 provides 里要写 translator。

import type { MainContext, Serving, TranslatorState } from '@konkon-lab/foxpanel-sdk';
import { fromProcess, PROCESS_ONLY } from './ime-services.ts';

// 登记成翻译服务：translate 把一句文字翻译成 target(语言标签)并返回译文，出错时抛出异常；页面发的调用、不是文字的参数按失败回
export function serveTranslator(ctx: MainContext, translate: (text: string, target: string) => string | Promise<string>): Serving<TranslatorState> {
  const serving = ctx.relay.serve('translator', {
    translate(caller, text, target) {
      if (!fromProcess(caller)) throw new Error(PROCESS_ONLY);
      if (typeof text !== 'string' || typeof target !== 'string') throw new Error('参数不对');
      return translate(text, target);
    },
  });
  serving.publish({});
  return serving;
}
