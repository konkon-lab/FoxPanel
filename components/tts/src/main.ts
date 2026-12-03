// 语音合成(主进程部分)：一个发送目标(远程服务 output)。收到发送就把译文交给选用的合成服务(远程服务 synthesizer 的一个提供方)合成，
// 合成好的音频按顺序交给媒体页部分播放。选用哪一家是本组件的设置 provider(组件 id，空 = 没选)。
// 选了的那一家接上了(登记并发布了状态)才登记成发送目标，没选、没接上时撤掉登记。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { serveOutput } from '../../_shared/ime-services.ts';
import { errorText, isObject } from '../../_shared/util.ts';
import { PLAY } from './channels.ts';

// 一次合成最多等这么久(毫秒)：比各家合成服务自己的时限长，在宿主允许的 15–60 秒之内
const SYNTHESIZE_WAIT_MS = 45_000;

export default {
  name: 'yanuo.tts',
  apply(ctx: MainContext) {
    const provider = String(ctx.config['provider'] ?? '');
    const synthesizers = ctx.relay.every('synthesizer', { waitMs: SYNTHESIZE_WAIT_MS });
    let queue = Promise.resolve();   // 合成排队，一次一句；撤掉登记再登记时接着排

    // 合成一句并交给媒体页部分；合成服务交回来的结果收窄后才用
    async function speak(text: string): Promise<void> {
      if (!chosen.running()) throw new Error(`${provider} is not running`);
      const started = Date.now();
      const result: unknown = await synthesizers.call(provider, 'synthesize', text);
      if (!isObject(result) || !(result['audio'] instanceof Uint8Array) || typeof result['mime'] !== 'string') {
        throw new Error(`${provider} returned something other than audio`);
      }
      ctx.log(`${provider} synthesized ${[...text].length} chars in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      ctx.bus.send(PLAY, { audio: result['audio'], mime: result['mime'] });
    }

    // 选用的那一家接上时登记成发送目标：只收发送，不收自动送出和 PIN 的实时内容；空的不读
    const chosen = followChosen(ctx, {
      service: 'synthesizer',
      every: synthesizers,
      provider,
      serve: () => serveOutput(ctx, {
        send({ spoken }) {
          const text = spoken.trim();
          if (!text) return;
          queue = queue.then(() => speak(text)).catch((e: unknown) => ctx.log(`synthesize failed: ${errorText(e)}`, 'error'));
        },
      }),
    });
  },
};
