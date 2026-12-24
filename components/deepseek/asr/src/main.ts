// DeepSeek 的识别服务(主进程部分)：登记成远程服务 recognizer，由语音输入组件选用。每次识别缓存接收的 PCM，说话结束时整段提交识别，
// 文字作为完整的一句返回；录音达到单段上限时提交该段并继续缓存下一段。各次识别的请求依次排队，结果按录音顺序输出；
// 识别取消、组件卸载后，排队中的录音不上传。按接口返回的音频时长记录用量。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { unlessAborted } from '../../../_shared/abortable.ts';
import { ASR_BYTES_PER_SEC } from '../../../_shared/pcm.ts';
import { NOT_LISTENING, serveRecognizer, type Hearing } from '../../../_shared/recognition.ts';
import { recordUsage } from '../../../_shared/usage.ts';
import { errorText } from '../../../_shared/util.ts';
import { deepseekKey, NO_KEY } from '../../shared/account.ts';
import { recognize } from '../../shared/asr.ts';
import { asrCost, asrSeconds } from '../../shared/pricing.ts';

const ITEM = 'asr';         // 用量里的项名(接口没有模型可选)
const SEGMENT_SEC = 100;    // 一段录音满这么多秒就送去识别(接口一段最长 120 秒)
const MIN_SEC = 0.3;        // 不到这么多秒的录音不送

export default {
  name: 'yanuo.asr-deepseek',
  apply(ctx: MainContext) {
    const key = deepseekKey(ctx);
    let queue = Promise.resolve();   // 识别排队，一次一段，各次识别共用

    // 识别一段音频，文字交给其所属的识别。请求发出后即计费：所属的识别取消后仍等待响应并记录用量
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
      let frames: Uint8Array<ArrayBuffer>[] = [];   // 当前段缓存的帧
      let bytes = 0;                                // 这一段的字节数
      const cancelled = new AbortController();      // 本次识别取消时中止

      // 本次识别的一段轮到时的处理：未取消时送去识别，等待结果期间取消则不再占用队列
      const turn = async (pcm: Uint8Array<ArrayBuffer>): Promise<void> => {
        const { signal } = cancelled;
        if (signal.aborted) return;
        try {
          await unlessAborted(transcribe(pcm, hearing), signal);
        } catch (e) {
          if (!signal.aborted) ctx.log(`recognize: ${errorText(e)}`, 'warn');
        }
      };

      // 将缓存的当前段提交识别；过短的予以丢弃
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
        queue = queue.then(() => turn(pcm));
      };

      return {
        audio(pcm) {
          frames.push(pcm);
          bytes += pcm.byteLength;
          if (bytes >= SEGMENT_SEC * ASR_BYTES_PER_SEC) submit();
        },
        end() {
          submit();
          return queue;
        },
        cancel() {
          frames = [];
          bytes = 0;
          cancelled.abort();
        },
      };
    });
  },
};
