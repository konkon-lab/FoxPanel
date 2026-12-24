// 语音合成(主进程部分)：一个发送目标(远程服务 output)。收到发送请求时将文本交由选用的合成服务(远程服务 synthesizer 生效的提供方)合成，
// 合成完成的音频按顺序交给媒体页部分。选用的合成服务是本组件的设置 provider(组件 id，空表示未选择)。
// 所选合成服务可用(已登记并发布状态)时登记为发送目标，未选择或不可用时注销。
// 设置 output 为 virtualMic 时声音送入虚拟麦克风：每句附带编号交给媒体页部分解码，解码所得的采样由本部分送入虚拟麦克风；
// 此时登记为发送目标还要求编号 0 的虚拟麦克风可送入声音。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { serveOutput } from '../../_shared/ime-services.ts';
import { textSetting } from '../../_shared/settings.ts';
import { errorText, isObject } from '../../_shared/util.ts';
import { PCM, PLAY, outputOf } from './channels.ts';
import { gatedServing } from './gate.ts';
import { micFeed } from './mic-feed.ts';

// 单次合成的最长等待时间(毫秒)：长于各合成服务自身的时限，且在宿主允许的 15–60 秒之内
const SYNTHESIZE_WAIT_MS = 45_000;

export default {
  name: 'yanuo.tts',
  apply(ctx: MainContext) {
    const provider = textSetting(ctx.config, 'provider');
    const toMic = outputOf(ctx.config) === 'virtualMic';
    const synthesizer = ctx.relay.use('synthesizer', { waitMs: SYNTHESIZE_WAIT_MS });
    let queue = Promise.resolve();   // 合成队列，逐句处理；注销后重新登记时队列延续，组件卸载时作废
    let closed = false;              // 组件已卸载：排队中的句子不合成，正在合成的一句不播放，均不记日志
    let seq = 0;                     // 送入虚拟麦克风的句子编号，从 1 起
    ctx.effect(() => () => { closed = true; });
    const feed = toMic ? micFeed(ctx.virtualMic, (text, level) => ctx.log(text, level)) : null;
    if (feed) {
      ctx.bus.on(PCM, data => feed.receive(data));
      ctx.effect(() => () => feed.close());
    }

    // 合成一句并交给媒体页部分；合成服务交回来的结果收窄后才用
    async function speak(text: string): Promise<void> {
      if (closed) return;
      if (!chosen.running()) throw new Error(`${provider} is not running`);
      const started = Date.now();
      const result: unknown = await synthesizer.call('synthesize', text);
      if (closed) return;
      if (!isObject(result) || !(result['audio'] instanceof Uint8Array) || typeof result['mime'] !== 'string') {
        throw new Error(`${provider} returned something other than audio`);
      }
      ctx.log(`${provider} synthesized ${[...text].length} chars in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      if (!feed) return ctx.bus.send(PLAY, { audio: result['audio'], mime: result['mime'] });
      feed.expect(++seq);
      ctx.bus.send(PLAY, { seq, audio: result['audio'], mime: result['mime'] });
    }

    // 登记为发送目标：仅接收发送内容，不接收自动送出和 PIN 的实时内容；空文本不朗读
    const serve = () => serveOutput(ctx, {
      send({ spoken }) {
        const text = spoken.trim();
        if (!text) return;
        queue = queue.then(() => speak(text)).catch((e: unknown) => { if (!closed) ctx.log(`synthesize failed: ${errorText(e)}`, 'error'); });
      },
    });

    // 编号 0 的虚拟麦克风是否可送入声音；核心尚未告知状态时为 null
    const micReady = (): boolean | null => {
      const state = ctx.virtualMic.state;
      return state ? state.mics.some(m => m.index === 0 && m.ready) : null;
    };

    // 虚拟麦克风无法送入声音时，等待中的句子作废
    if (feed) ctx.virtualMic.watch(() => { if (micReady() === false) feed.lost(); });

    // 所选合成服务可用时登记；送入虚拟麦克风时登记取决于虚拟麦克风是否可送入声音，无法送入时撤销并记一行日志
    const chosen = followChosen(ctx, {
      service: 'synthesizer',
      remote: synthesizer,
      provider,
      serve: () => (toMic
        ? gatedServing({
            ready: micReady,
            watch: fn => ctx.virtualMic.watch(fn),
            open: serve,
            closed: () => ctx.log('virtual microphone is not ready', 'warn'),
          })
        : serve()),
    });
  },
};
