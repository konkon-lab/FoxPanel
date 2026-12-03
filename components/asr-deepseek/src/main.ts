// DeepSeek 的识别服务(主进程部分)：登记成远程服务 recognizer，由语音输入组件选用。每次识别把送来的 PCM 攒着，说完时整段送去识别，
// 文字作为说完的一句交回去；录音满一段的上限就送出这一段、接着攒下一段。各次识别的请求排成一队，结果按录的先后出。
// 按接口报的音频时长记用量。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { ASR_BYTES_PER_SEC } from '../../_shared/pcm.ts';
import { NOT_LISTENING, serveRecognizer, type Hearing } from '../../_shared/recognition.ts';
import { recordUsage } from '../../_shared/usage.ts';
import { errorText } from '../../_shared/util.ts';
import { deepseekKey, NO_KEY } from '../../_deepseek/account.ts';
import { recognize } from '../../_deepseek/asr.ts';
import { asrCost, asrSeconds } from '../../_deepseek/pricing.ts';

const ITEM = 'asr';         // 用量里的项名(接口没有模型可选)
const SEGMENT_SEC = 100;    // 一段录音满这么多秒就送去识别(接口一段最长 120 秒)
const MIN_SEC = 0.3;        // 不到这么多秒的录音不送

export default {
  name: 'yanuo.asr-deepseek',
  apply(ctx: MainContext) {
    const key = deepseekKey(ctx.config);
    let queue = Promise.resolve();   // 识别排队，一次一段，各次识别共用

    // 识别一段，文字交给它所属的那一次
    async function transcribe(pcm: Uint8Array<ArrayBuffer>, hearing: Hearing): Promise<void> {
      const { text, durationMs } = await recognize(key, pcm);
      const seconds = asrSeconds(durationMs);
      ctx.log(`recognized ${(durationMs / 1000).toFixed(1)}s of audio`);
      if (seconds > 0) recordUsage(ctx, ITEM, { seconds }, asrCost(seconds));
      hearing.text(text, true);
    }

    serveRecognizer(ctx, hearing => {
      if (!key) {
        ctx.log(NO_KEY, 'error');
        hearing.failed();
        return NOT_LISTENING;
      }
      let frames: Uint8Array<ArrayBuffer>[] = [];   // 这一段攒着的帧
      let bytes = 0;                                // 这一段的字节数

      // 把攒着的这一段送去识别；太短的丢掉
      const submit = (): void => {
        const pcm = new Uint8Array(bytes);
        let at = 0;
        for (const f of frames) {
          pcm.set(f, at);
          at += f.byteLength;
        }
        frames = [];
        bytes = 0;
        if (pcm.byteLength < MIN_SEC * ASR_BYTES_PER_SEC) return;
        queue = queue.then(() => transcribe(pcm, hearing)).catch((e: unknown) => ctx.log(`recognize: ${errorText(e)}`, 'warn'));
      };

      return {
        audio(pcm) {
          frames.push(pcm);
          bytes += pcm.byteLength;
          if (bytes >= SEGMENT_SEC * ASR_BYTES_PER_SEC) submit();
        },
        end: submit,
        cancel() {
          frames = [];
          bytes = 0;
        },
      };
    });
  },
};
