// 语音输入(主进程部分)：远程服务 dictation 的提供方。管麦克风、跟随 VRChat 静音键、说完自动发送；
// 媒体页部分采到的音频一帧帧送给选用的识别服务(远程服务 recognizer 的一个提供方)，那一家写在状态里的识别结果经远程服务 keyboard 交给输入法组件。
// 选用哪一家是本组件的设置 provider(组件 id，空 = 没选)。选了的那一家接上了(登记并发布了状态)才登记成语音输入，没选、没接上时撤掉登记。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { followMute } from '../../_shared/follow-mute.ts';
import { serveDictation } from '../../_shared/ime-services.ts';
import { frameBytes } from '../../_shared/pcm.ts';
import { MIC, MIC_ERROR, PCM, READY } from './channels.ts';
import { Results } from './results.ts';

export default {
  name: 'yanuo.asr',
  apply(ctx: MainContext) {
    const c = ctx.config;
    const provider = String(c['provider'] ?? '');
    const autoSend = c['autoSend'] === true;
    const kb = ctx.relay.use('keyboard');
    const recognizers = ctx.relay.every('recognizer');
    const results = new Results();
    let session = Date.now();   // 最近开始的那一次识别的编号：从加载时的毫秒时间起，每次开始加 1
    let floor = session + 1;    // 编号不小于它的结果才要
    let on = false;             // 在语音输入：麦克风开着，音频在送给选用的那一家

    const mic = (open: boolean): void => ctx.bus.send(MIC, open);

    // 语音输入按钮按下：选用的那一家没接上时告诉键盘语音输入结束
    const start = (): void => {
      if (!chosen.running()) {
        kb.tell('dictationEnded');
        return;
      }
      session++;
      recognizers.tell(provider, 'begin', session);
      mic(true);
      on = true;
    };

    // 说完了：关麦克风，这一次的结果照常等着
    const stop = (): void => {
      if (!on) return;
      on = false;
      mic(false);
      recognizers.tell(provider, 'end', session);
    };

    // 不要了：关麦克风，在语音输入的那一次取消，到这时为止各次的结果都不用
    const drop = (): void => {
      mic(false);
      if (on) recognizers.tell(provider, 'cancel', session);
      on = false;
      floor = session + 1;
    };

    // 读选用的那一家在名单里的状态，照算出的各步做
    const look = (): void => {
      const state = recognizers.list.find(p => p.component === provider)?.state ?? null;
      for (const step of results.read(state, { session, floor, on, autoSend })) {
        switch (step.kind) {
          case 'dictated': kb.tell('dictated', step.text, false); break;
          case 'insert': kb.tell('insert', step.text); break;
          case 'send': kb.tell('act', { kind: 'send' }); break;
          case 'warn': ctx.log(`${provider}: ${step.text}`, 'warn'); break;
          case 'failed':
            on = false;
            mic(false);
            ctx.log(`${provider} stopped recognizing`, 'warn');
            kb.tell('dictationEnded');
            break;
        }
      }
    };

    // 选用的那一家接上时登记成语音输入；它停了、登记变成等着时都按不要了收场
    const chosen = followChosen(ctx, {
      service: 'recognizer',
      every: recognizers,
      provider,
      serve: () => serveDictation(ctx, { start, stop, standby: drop }),
      stopped: drop,
    });
    recognizers.watch(look);
    look();

    // 键盘没有状态了(输入法组件关了、停了)按不要了收场；在语音输入时键盘说没在语音输入，按说完了收场
    kb.watch(state => {
      if (state === null) drop();
      else if (on && state.dictating === false) stop();
    });

    ctx.bus.on(PCM, data => {
      const pcm = on ? frameBytes(data) : null;
      if (pcm) recognizers.tell(provider, 'audio', session, pcm);
    });
    // 麦克风打不开：在语音输入时按说完了收场并告诉键盘
    ctx.bus.on(MIC_ERROR, message => {
      ctx.log(`cannot open microphone: ${String(message)}`, 'error');
      if (!on) return;
      stop();
      kb.tell('dictationEnded');
    });
    // 媒体页部分加载好了(页面重载过、开始时页面还没加载好)：在语音输入时把麦克风开上
    ctx.bus.on(READY, () => {
      if (on) mic(true);
    });
    // 加载时关一次麦克风：组件进程重启后媒体页部分里的可能还开着
    mic(false);

    if (c['followMute'] !== false) followMute(ctx, kb, () => chosen.serving()?.active === true);
    ctx.effect(() => drop);
  },
};
