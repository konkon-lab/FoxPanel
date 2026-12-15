// 翻译(主进程部分)：远程服务 translation 的提供方。收到一句就交给选用的翻译服务(远程服务 translator 的一个提供方)翻译成目标语言，
// 最近的译文缓存起来。选用哪一家是本组件的设置 provider(组件 id，空 = 没选)，目标语言是设置 target(语言标签)。
// 选了的那一家接上了(登记并发布了状态)才登记成翻译，没选、没接上时撤掉登记。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { serveTranslation } from '../../_shared/ime-services.ts';
import { translatorClient } from '../../_shared/translator-client.ts';

const CACHE = 50;   // 缓存的最近译文条数

export default {
  name: 'yanuo.mt',
  apply(ctx: MainContext) {
    const provider = String(ctx.config['provider'] ?? '');
    const target = String(ctx.config['target']);
    const translators = ctx.relay.every('translator');
    // 一句交给选用的那一家，同一句不发第二个请求
    const client = translatorClient({
      id: () => provider,
      call: (text, to, prompt) => translators.call(provider, 'translate', text, to, prompt),
    }, CACHE);

    // 选用的那一家接上时登记成翻译，给它的提示词总是空的；它停了时清空缓存(它重载之后译文可能不一样)
    followChosen(ctx, {
      service: 'translator',
      every: translators,
      provider,
      serve: () => serveTranslation(ctx, text => client.translate(text, target, '')),
      stopped: () => client.clear(),
    });
  },
};
