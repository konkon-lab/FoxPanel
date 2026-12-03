// 听写(主进程部分)：接管听写按钮；开始时让媒体页部分开麦克风，录下的 PCM 在停下时整段送去识别，结果插入输入框。
// 录音满一段的上限就送出这一段、接着录下一段。可以跟随 VRChat 静音键自动开关，可以识别完直接发送；按接口报的音频时长记用量。
// 识别结果、听写结束、发送经远程服务 keyboard 交给输入法组件，是否在听写从它的状态里读。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followMute } from '../../_shared/follow-mute.ts';
import { ASR_BYTES_PER_SEC, frameBytes } from '../../_shared/pcm.ts';
import { recordUsage } from '../../_shared/usage.ts';
import { errorText } from '../../_shared/util.ts';
import { deepseekKey, NO_KEY } from '../../_deepseek/account.ts';
import { recognize } from '../../_deepseek/asr.ts';
import { asrCost, asrSeconds } from '../../_deepseek/pricing.ts';
import { MIC, MIC_ERROR, PCM } from './channels.ts';

const ITEM = 'asr';         // 用量里的项名(接口没有模型可选)
const SEGMENT_SEC = 100;    // 一段录音满这么多秒就送去识别(接口一段最长 120 秒)
const MIN_SEC = 0.3;        // 不到这么多秒的录音不送

export default {
  name: 'yanuo.asr-deepseek',
  apply(ctx: MainContext) {
    const c = ctx.config;
    const kb = ctx.relay.use('keyboard');
    const key = deepseekKey(c);
    const sendAfter = c['sendAfter'] === true;
    let on = false;                              // 正在听写
    let frames: Uint8Array<ArrayBuffer>[] = [];  // 这一段录到的帧
    let bytes = 0;                               // 这一段的字节数
    let queue = Promise.resolve();               // 识别排队，一次一段，结果按录的先后插入

    // 识别一段，文字插入输入框
    async function transcribe(pcm: Uint8Array<ArrayBuffer>): Promise<void> {
      const { text, durationMs } = await recognize(key, pcm);
      const seconds = asrSeconds(durationMs);
      ctx.log(`recognized ${(durationMs / 1000).toFixed(1)}s of audio`);
      if (seconds > 0) recordUsage(ctx, ITEM, { seconds }, asrCost(seconds));
      const said = text.trim();
      if (!said) return;
      kb.tell('insert', said);
      if (sendAfter) kb.tell('act', { kind: 'send' });
    }

    // 把这一段录音送去识别；太短的丢掉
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
      queue = queue.then(() => transcribe(pcm)).catch((e: unknown) => ctx.log(`recognize: ${errorText(e)}`, 'warn'));
    };

    // 停下：关麦克风，录到的这一段送去识别
    const halt = (): void => {
      if (!on) return;
      on = false;
      ctx.bus.send(MIC, false);
      submit();
    };

    ctx.input.register({
      start() {
        if (!key) {
          ctx.log(NO_KEY, 'error');
          kb.tell('dictationEnded');
          return;
        }
        on = true;
        ctx.bus.send(MIC, true);
      },
      stop: halt,
    });
    ctx.bus.on(PCM, data => {
      const pcm = on ? frameBytes(data) : null;
      if (!pcm) return;
      frames.push(pcm);
      bytes += pcm.byteLength;
      if (bytes >= SEGMENT_SEC * ASR_BYTES_PER_SEC) submit();
    });
    // 麦克风打不开：停下并告诉键盘
    ctx.bus.on(MIC_ERROR, message => {
      ctx.log(`cannot open microphone: ${String(message)}`, 'error');
      if (!on) return;
      halt();
      kb.tell('dictationEnded');
    });

    if (c['followMute'] !== false) followMute(ctx, kb);
    ctx.effect(() => halt);
  },
};
