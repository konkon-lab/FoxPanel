// 语音输入(主进程部分)：远程服务 dictation 的提供方。负责麦克风、跟随 VRChat 静音键、说完自动发送；
// 媒体页部分采集的音频逐帧发送给所选识别服务(远程服务 recognizer 的一个提供方)，该服务发布在状态中的识别结果经远程服务 keyboard 交给输入法组件。
// 所选识别服务状态中的 audio 为假(自行采集声音)时不打开麦克风、不发送音频。
// 所选识别服务由本组件的设置 provider 指定(组件 id，空 = 未选择)。所选服务可用(已登记并发布状态)时才登记为语音输入，未选择或不可用时注销登记。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { followMute } from '../../_shared/follow-mute.ts';
import { serveDictation } from '../../_shared/ime-services.ts';
import { frameBytes } from '../../_shared/pcm.ts';
import { MIC, MIC_ERROR, PCM, READY } from './channels.ts';
import { readState, Results } from './results.ts';

export default {
  name: 'yanuo.asr',
  apply(ctx: MainContext) {
    const c = ctx.config;
    const provider = String(c['provider'] ?? '');
    const autoSend = c['autoSend'] === true;
    const kb = ctx.relay.use('keyboard');
    const recognizers = ctx.relay.every('recognizer');
    const results = new Results();
    let session = Date.now();   // 最近一次识别的编号：从加载时的毫秒时间起，每次开始加 1
    let floor = session + 1;    // 仅采用编号不小于该值的结果
    let on = false;             // 语音输入进行中：所选识别服务正在识别
    let feeding = false;        // 语音输入进行中且所选识别服务需要音频：麦克风已打开，音频正在发送

    // 打开或关闭麦克风，并同步更新 feeding
    const mic = (open: boolean): void => {
      feeding = open;
      ctx.bus.send(MIC, open);
    };

    // 所选识别服务在名单中的状态；不在名单中或尚未发布时为 null
    const chosenState = (): unknown => recognizers.list.find(p => p.component === provider)?.state ?? null;

    // 语音输入按钮按下：所选识别服务不可用或状态不符合约定(记录警告)时通知键盘语音输入结束；该服务需要音频时才打开麦克风
    const start = (): void => {
      const state = chosen.running() ? readState(chosenState()) : null;
      if (!state) {
        if (chosen.running()) ctx.log(`${provider}: the published state does not follow the recognizer contract`, 'warn');
        kb.tell('dictationEnded');
        return;
      }
      session++;
      recognizers.tell(provider, 'begin', session);
      if (state.audio) mic(true);
      on = true;
    };

    // 说话结束：关闭麦克风，继续等待本次识别的结果
    const stop = (): void => {
      if (!on) return;
      on = false;
      mic(false);
      recognizers.tell(provider, 'end', session);
    };

    // 放弃识别：关闭麦克风，取消进行中的识别，此前各次识别的结果均不采用
    const drop = (): void => {
      mic(false);
      if (on) recognizers.tell(provider, 'cancel', session);
      on = false;
      floor = session + 1;
    };

    // 读取所选识别服务在名单中的状态，按计算出的步骤执行
    const look = (): void => {
      for (const step of results.read(chosenState(), { session, floor, on, autoSend })) {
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

    // 所选识别服务可用时登记为语音输入；该服务停止或登记转为待命时均按放弃识别处理
    const chosen = followChosen(ctx, {
      service: 'recognizer',
      every: recognizers,
      provider,
      serve: () => serveDictation(ctx, { start, stop, standby: drop }),
      stopped: drop,
    });
    recognizers.watch(look);
    look();

    // 键盘状态为空(输入法组件已关闭或停止)时按放弃识别处理；语音输入期间键盘状态显示未在语音输入时，按说话结束处理
    kb.watch(state => {
      if (state === null) drop();
      else if (on && state.dictating === false) stop();
    });

    ctx.bus.on(PCM, data => {
      const pcm = feeding ? frameBytes(data) : null;
      if (pcm) recognizers.tell(provider, 'audio', session, pcm);
    });
    // 麦克风无法打开：语音输入期间按说话结束处理并通知键盘
    ctx.bus.on(MIC_ERROR, message => {
      ctx.log(`cannot open microphone: ${String(message)}`, 'error');
      if (!on) return;
      stop();
      kb.tell('dictationEnded');
    });
    // 媒体页部分加载完成(页面重载过、开始时页面尚未加载完成)：麦克风应处于打开状态时重新打开
    ctx.bus.on(READY, () => {
      if (feeding) mic(true);
    });
    // 加载时关闭一次麦克风：组件进程重启后，媒体页部分的麦克风可能仍处于打开状态
    mic(false);

    if (c['followMute'] !== false) followMute(ctx, kb, () => chosen.serving()?.active === true);
    ctx.effect(() => drop);
  },
};
