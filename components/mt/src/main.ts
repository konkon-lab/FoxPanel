// 翻译(主进程部分)：远程服务 translation 的提供方。收到的每句文字交由所选翻译服务(远程服务 translator 生效的提供方)翻译为目标语言，
// 最近的译文缓存起来。所选翻译服务是本组件的设置 provider(组件 id，空 = 未选择)，目标语言是设置 target(语言标签)。
// 所选翻译服务已登记并发布状态时登记为翻译；未选择或该服务未就绪时撤销登记。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { serveTranslation } from '../../_shared/ime-services.ts';
import { textSetting } from '../../_shared/settings.ts';
import { translatorClient } from '../../_shared/translator-client.ts';

const CACHE = 50;   // 缓存的最近译文条数

export default {
  name: 'yanuo.mt',
  apply(ctx: MainContext) {
    const provider = textSetting(ctx.config, 'provider');
    const target = textSetting(ctx.config, 'target');
    const translator = ctx.relay.use('translator');
    // 每句交由所选翻译服务处理，相同原文不重复请求
    const client = translatorClient({
      id: () => provider,
      call: (text, to, prompt) => translator.call('translate', text, to, prompt),
    }, CACHE);

    // 所选翻译服务就绪时登记为翻译，提示词始终为空；该服务停止时清空缓存(重载后译文可能不同)
    followChosen(ctx, {
      service: 'translator',
      remote: translator,
      provider,
      serve: () => serveTranslation(ctx, text => client.translate(text, target, '')),
      stopped: () => client.clear(),
    });
  },
};
