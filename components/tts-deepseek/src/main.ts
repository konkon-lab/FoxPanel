// DeepSeek 的语音合成：一个合成服务(远程服务 synthesizer)。把一句文字合成一段 WAV 交回去；每句按计费字符记用量。

import type { MainContext, SynthesizedAudio } from '@konkon-lab/foxpanel-sdk';
import { serveSynthesizer } from '../../_shared/speech.ts';
import { recordUsage } from '../../_shared/usage.ts';
import { deepseekKey, NO_KEY } from '../../_deepseek/account.ts';
import { ttsChars, ttsCost } from '../../_deepseek/pricing.ts';
import { synthesize, TTS_MAX_CHARS } from '../../_deepseek/tts.ts';

const ITEM = 'tts';   // 用量里的项名(接口没有模型可选)

export default {
  name: 'yanuo.tts-deepseek',
  apply(ctx: MainContext) {
    const key = deepseekKey(ctx.config);
    const voice = String(ctx.config['voice']);

    serveSynthesizer(ctx, async (text): Promise<SynthesizedAudio> => {
      if (!key) throw new Error(NO_KEY);
      if ([...text].length > TTS_MAX_CHARS) throw new Error(`at most ${TTS_MAX_CHARS} chars per sentence`);
      const audio = await synthesize(key, { voice, text });
      const chars = ttsChars(text);
      recordUsage(ctx, ITEM, { chars }, ttsCost(chars));
      return { audio, mime: 'audio/wav' };
    });
  },
};
