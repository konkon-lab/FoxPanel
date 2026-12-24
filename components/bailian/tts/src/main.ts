// 百炼的语音合成：一个合成服务(远程服务 synthesizer)。使用 CosyVoice 将一句文字合成为 mp3 并返回；每句按计费字符记用量。

import type { MainContext, SynthesizedAudio } from '@konkon-lab/foxpanel-sdk';
import { rowsSetting, textSetting } from '../../../_shared/settings.ts';
import { serveSynthesizer } from '../../../_shared/speech.ts';
import { recordUsage } from '../../../_shared/usage.ts';
import { bailianAccount, NO_KEY } from '../../shared/account.ts';
import { ttsCost } from '../../shared/pricing.ts';
import { modelFor, synthesize, TTS_MAX_CHARS } from '../../shared/tts.ts';

export default {
  name: 'yanuo.tts-bailian',
  apply(ctx: MainContext) {
    const { key, urls } = bailianAccount(ctx);
    const url = urls.tts;
    const voice = textSetting(ctx.config, 'voice');
    const model = modelFor({ model: textSetting(ctx.config, 'model'), voice, customVoices: rowsSetting(ctx.config, 'customVoices', ['name', 'id', 'model']) });
    let connected = false;           // 第一次合成成功时记一行连上了哪个地址

    serveSynthesizer(ctx, async (text): Promise<SynthesizedAudio> => {
      if (!key) throw new Error(NO_KEY);
      if ([...text].length > TTS_MAX_CHARS) throw new Error(`at most ${TTS_MAX_CHARS} chars per sentence`);
      const { mp3, characters } = await synthesize(key, { url, model, voice, text });
      if (!connected) {
        connected = true;
        ctx.log(`connected to ${new URL(url).host}`);
      }
      recordUsage(ctx, model, { chars: characters }, ttsCost(model, characters));
      return { audio: new Uint8Array(mp3), mime: 'audio/mpeg' };
    });
  },
};
