// 语音合成(主进程部分)：一个发送目标(远程服务 output)。收到发送请求时将文本交由选用的合成服务(远程服务 synthesizer 的一个提供方)合成，
// 合成好的音频按顺序交给媒体页部分播放。选用的合成服务由本组件的设置 provider 指定(组件 id，空表示未选择)。
// 所选合成服务可用(已登记并发布状态)时登记为发送目标，未选择或不可用时注销。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { serveOutput } from '../../_shared/ime-services.ts';
import { errorText, isObject } from '../../_shared/util.ts';
import { PLAY } from './channels.ts';

// 单次合成的最长等待时间(毫秒)：长于各合成服务自身的时限，且在宿主允许的 15–60 秒之内
const SYNTHESIZE_WAIT_MS = 45_000;

export default {
  name: 'yanuo.tts',
  apply(ctx: MainContext) {
    const provider = String(ctx.config['provider'] ?? '');
    const synthesizers = ctx.relay.every('synthesizer', { waitMs: SYNTHESIZE_WAIT_MS });
    let queue = Promise.resolve();   // 合成队列，逐句处理；注销后重新登记时队列延续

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

    // 所选合成服务可用时登记为发送目标：仅接收发送内容，不接收自动送出和 PIN 的实时内容；空文本不朗读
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
