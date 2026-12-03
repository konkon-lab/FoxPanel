// 翻译：发送前把原文翻译成目标语言(DeepSeek 对话模型)；最近的句子缓存起来；按输入、输出 Token 记用量。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { recordUsage } from '../../_shared/usage.ts';
import { errorText } from '../../_shared/util.ts';
import { deepseekKey, NO_KEY } from '../../_deepseek/account.ts';
import { chatCost } from '../../_deepseek/pricing.ts';
import { translate } from '../../_deepseek/translate.ts';

const CACHE = 50;   // 缓存的最近译文条数

export default {
  name: 'yanuo.mt-deepseek',
  apply(ctx: MainContext) {
    const key = deepseekKey(ctx.config);
    const model = String(ctx.config['model']);
    const target = String(ctx.config['target']);
    const cache = new Map<string, string>();   // 原文 → 译文，按放进去的先后

    ctx.translator.register(async raw => {
      const text = raw.trim();
      if (!text) return text;
      if (!key) {
        ctx.log(NO_KEY, 'error');
        throw new Error(NO_KEY);
      }
      const hit = cache.get(text);
      if (hit !== undefined) return hit;
      const asked = new Date();
      let res: Awaited<ReturnType<typeof translate>>;
      try {
        res = await translate(key, { model, target, text });
      } catch (e) {
        ctx.log(`request failed: ${errorText(e)}`, 'warn');
        throw e;
      }
      ctx.log(`translated ${[...text].length} chars to ${target}`);
      const t = res.tokens;
      recordUsage(ctx, model, { input: t.hit + t.miss, output: t.output }, chatCost(model, t, asked));
      cache.set(text, res.text);
      const oldest = cache.keys().next().value;
      if (cache.size > CACHE && oldest !== undefined) cache.delete(oldest);
      return res.text;
    });
  },
};
