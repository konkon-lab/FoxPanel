// 百炼的识别服务(主进程部分)：登记成远程服务 recognizer，由语音输入组件选用。每次识别连一条实时识别的连接，
// 将接收的 PCM 转发给该连接，半句和整句按到达顺序返回；说完和取消都是断开连接。按发给百炼的音频秒数记用量。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { ASR_BYTES_PER_SEC } from '../../../_shared/pcm.ts';
import { NOT_LISTENING, serveRecognizer } from '../../../_shared/recognition.ts';
import { textSetting } from '../../../_shared/settings.ts';
import { recordUsage } from '../../../_shared/usage.ts';
import { bailianAccount, NO_KEY } from '../../shared/account.ts';
import { AsrStream } from '../../shared/asr.ts';
import { asrCost } from '../../shared/pricing.ts';

const FLUSH_SEC = 10;   // 识别时长累计到这么多秒记一次用量

export default {
  name: 'yanuo.asr-bailian',
  apply(ctx: MainContext) {
    const { key, urls } = bailianAccount(ctx);
    const opts = { url: urls.asr, model: textSetting(ctx.config, 'model'), language: textSetting(ctx.config, 'language') };
    let bytes = 0;   // 发给百炼、还没记进用量的音频字节，各次识别累计

    // 识别时长记进用量
    const flush = (): void => {
      const seconds = bytes / ASR_BYTES_PER_SEC;
      bytes = 0;
      if (seconds > 0) recordUsage(ctx, opts.model, { seconds }, asrCost(opts.model, seconds));
    };

    serveRecognizer(ctx, hearing => {
      if (!key) {
        ctx.log(NO_KEY, 'error');
        hearing.failed();
        return NOT_LISTENING;
      }
      let sentence = 0;   // 这一句到目前发出的音频字节

      // 停下：断开识别，把剩下的时长记进用量
      const halt = (): void => {
        asr.stop();
        flush();
      };

      const asr = new AsrStream(key, opts, {
        text: (text, final) => {
          hearing.text(text, final);
          if (!final) return;
          ctx.log(`recognized ${(sentence / ASR_BYTES_PER_SEC).toFixed(1)}s of audio`);
          sentence = 0;
        },
        sent: n => {
          bytes += n;
          sentence += n;
          if (bytes >= FLUSH_SEC * ASR_BYTES_PER_SEC) flush();
        },
        gaveUp: () => {
          flush();
          hearing.failed();
        },
        error: message => ctx.log(`recognize: ${message}`, 'warn'),
      });
      return { audio: pcm => asr.push(pcm), end: halt, cancel: halt };
    });
  },
};
