// DeepSeek 的翻译：一个翻译服务(远程服务 translator)。使用对话模型将一段文字翻译为目标语言并返回，提示词写进系统提示；每句按输入、输出 Token 记用量。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { englishName } from '../../../_shared/language.ts';
import { textSetting } from '../../../_shared/settings.ts';
import { serveTranslator } from '../../../_shared/translation.ts';
import { recordUsage } from '../../../_shared/usage.ts';
import { errorText } from '../../../_shared/util.ts';
import { deepseekKey, NO_KEY } from '../../shared/account.ts';
import { chatCost } from '../../shared/pricing.ts';
import { translate } from '../../shared/translate.ts';

export default {
  name: 'yanuo.mt-deepseek',
  apply(ctx: MainContext) {
    const key = deepseekKey(ctx);
    const model = textSetting(ctx.config, 'model');

    // tag 是目标语言的标签，请求里写它的英文名
    const translateText = async (text: string, tag: string, prompt: string): Promise<string> => {
      if (!key) {
        ctx.log(NO_KEY, 'error');
        throw new Error(NO_KEY);
      }
      const target = englishName(tag);
      if (target === null) throw new Error(`unknown target language: ${tag}`);
      const asked = new Date();
      let res: Awaited<ReturnType<typeof translate>>;
      try {
        res = await translate(key, { model, target, prompt, text });
      } catch (e) {
        ctx.log(`request failed: ${errorText(e)}`, 'warn');
        throw e;
      }
      ctx.log(`translated ${[...text].length} chars to ${target}`);
      const t = res.tokens;
      recordUsage(ctx, model, { input: t.hit + t.miss, output: t.output }, chatCost(model, t, asked));
      return res.text;
    };
    serveTranslator(ctx, { prompt: true, translate: translateText });
  },
};
