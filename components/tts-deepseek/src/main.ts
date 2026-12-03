// 语音合成(主进程部分)：收到发送就把译文合成一段 WAV，按顺序交给媒体页部分播放；每句按计费字符记用量。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { recordUsage } from '../../_shared/usage.ts';
import { errorText } from '../../_shared/util.ts';
import { deepseekKey, NO_KEY } from '../../_deepseek/account.ts';
import { ttsChars, ttsCost } from '../../_deepseek/pricing.ts';
import { synthesize, TTS_MAX_CHARS } from '../../_deepseek/tts.ts';
import { PLAY } from './channels.ts';

const ITEM = 'tts';   // 用量里的项名(接口没有模型可选)

export default {
  name: 'yanuo.tts-deepseek',
  apply(ctx: MainContext) {
    const key = deepseekKey(ctx.config);
    const voice = String(ctx.config['voice']);
    let queue = Promise.resolve();   // 合成排队，一次一句

    async function speak(text: string): Promise<void> {
      if (!key) throw new Error(NO_KEY);
      if ([...text].length > TTS_MAX_CHARS) throw new Error(`at most ${TTS_MAX_CHARS} chars per sentence`);
      const started = Date.now();
      const wav = await synthesize(key, { voice, text });
      ctx.log(`synthesized ${[...text].length} chars in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      const chars = ttsChars(text);
      recordUsage(ctx, ITEM, { chars }, ttsCost(chars));
      ctx.bus.send(PLAY, wav);
    }

    ctx.output.register({
      send({ spoken }) {
        const text = spoken.trim();
        if (!text) return;
        queue = queue.then(() => speak(text)).catch((e: unknown) => ctx.log(`synthesize failed: ${errorText(e)}`, 'error'));
      },
    });
  },
};
