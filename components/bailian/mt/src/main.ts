// 百炼的翻译：一个翻译服务(远程服务 translator)。使用 Qwen-MT 将一句文字翻译为目标语言并返回；每句按输入、输出 Token 记用量。不看提示词。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { englishName } from '../../../_shared/language.ts';
import { textSetting } from '../../../_shared/settings.ts';
import { serveTranslator } from '../../../_shared/translation.ts';
import { errorText } from '../../../_shared/util.ts';
import { recordUsage } from '../../../_shared/usage.ts';
import { bailianAccount, NO_KEY } from '../../shared/account.ts';
import { mtCost } from '../../shared/pricing.ts';
import { translate } from '../../shared/translate.ts';

export default {
  name: 'yanuo.mt-bailian',
  apply(ctx: MainContext) {
    const { key, urls } = bailianAccount(ctx);
    const url = urls.mt;
    const model = textSetting(ctx.config, 'model');

    // tag 是目标语言的标签，请求里写它的英文名
    const translateText = async (text: string, tag: string): Promise<string> => {
      if (!key) {
        ctx.log(NO_KEY, 'error');
        throw new Error(NO_KEY);
      }
      const target = englishName(tag);
      if (target === null) throw new Error(`unknown target language: ${tag}`);
      let res: Awaited<ReturnType<typeof translate>>;
      try {
        res = await translate(key, { url, model, target, text });
      } catch (e) {
        ctx.log(`request failed: ${errorText(e)}`, 'warn');
        throw e;
      }
      ctx.log(`translated ${[...text].length} chars to ${target}`);
      recordUsage(ctx, model, { input: res.input, output: res.output }, mtCost(model, res.input, res.output));
      return res.text;
    };
    serveTranslator(ctx, { prompt: false, translate: translateText });
  },
};
