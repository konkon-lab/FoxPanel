// 翻译(主进程部分)：远程服务 translation 的提供方。收到一句就交给选用的翻译服务(远程服务 translator 的一个提供方)翻译成目标语言，
// 最近的译文缓存起来。选用哪一家是本组件的设置 provider(组件 id，空 = 没选)，目标语言是设置 target(语言标签)。
// 选了的那一家接上了(登记并发布了状态)才登记成翻译，没选、没接上时撤掉登记。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { serveTranslation } from '../../_shared/ime-services.ts';

const CACHE = 50;           // 缓存的最近译文条数
const ANSWER_MS = 12_000;   // 一句翻译最多等这么久(毫秒)：比约定里翻译服务自己的 10 秒时限长，比调用方等的 15 秒短

// work 在 ms 毫秒里没有结果时按 late 给的错误失败；之后才到的结果和失败都不用
function within<T>(work: Promise<T>, ms: number, late: () => Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(late()), ms);
    work.then(
      value => { clearTimeout(timer); resolve(value); },
      (e: unknown) => { clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); },
    );
  });
}

export default {
  name: 'yanuo.mt',
  apply(ctx: MainContext) {
    const provider = String(ctx.config['provider'] ?? '');
    const target = String(ctx.config['target']);
    const translators = ctx.relay.every('translator');
    const cache = new Map<string, Promise<string>>();   // 原文 → 还在翻译的或翻译好的译文，按放进去的先后

    // 把一句交给选用的那一家；它交回来的结果收窄后才用
    async function ask(text: string): Promise<string> {
      const result: unknown = await within(
        translators.call(provider, 'translate', text, target),
        ANSWER_MS,
        () => new Error(`${provider} did not answer in ${ANSWER_MS / 1000}s`),
      );
      const translated = typeof result === 'string' ? result.trim() : '';
      if (!translated) throw new Error(`${provider} returned something other than text`);
      return translated;
    }

    // 翻译一句：缓存里有的(含还在翻译的)直接用，同一句不发第二个请求；失败的不留在缓存里
    function translate(raw: string): string | Promise<string> {
      const text = raw.trim();
      if (!text) return text;
      const hit = cache.get(text);
      if (hit) return hit;
      const asked = ask(text);
      cache.set(text, asked);
      const oldest = cache.keys().next().value;
      if (cache.size > CACHE && oldest !== undefined) cache.delete(oldest);
      asked.catch(() => { if (cache.get(text) === asked) cache.delete(text); });
      return asked;
    }

    // 选用的那一家接上时登记成翻译；它停了时清空缓存(它重载之后译文可能不一样)
    followChosen(ctx, {
      service: 'translator',
      every: translators,
      provider,
      serve: () => serveTranslation(ctx, translate),
      stopped: () => cache.clear(),
    });
  },
};
