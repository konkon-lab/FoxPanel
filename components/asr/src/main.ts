// 语音输入(主进程部分)：远程服务 dictation 的提供方。负责麦克风、跟随 VRChat 静音键、说完自动发送、标点方式、没有声音时自动结束；
// 收音期间每帧发布麦克风的音量，说话结束后等待结果的那一次出完时告知键盘；
// 媒体页部分采集的音频逐帧发送给所选识别服务(远程服务 recognizer 生效的提供方)，该服务发布在状态中的识别结果经远程服务 keyboard 交给输入法组件。
// 所选识别服务状态中的 audio 为假(自行采集声音)时不打开麦克风、不发送音频。
// 所选识别服务是本组件的设置 provider(组件 id，空 = 未选择)。所选服务可用(已登记并发布状态)时才登记为语音输入，未选择或不可用时注销登记。

import type { DictationEnding, MainContext } from '@konkon-lab/foxpanel-sdk';
import { followChosen } from '../../_shared/chosen.ts';
import { followMute } from '../../_shared/follow-mute.ts';
import { serveDictation } from '../../_shared/ime-services.ts';
import { ASR_BYTES_PER_SEC, frameBytes } from '../../_shared/pcm.ts';
import { choiceSetting, textSetting, toggleSetting } from '../../_shared/settings.ts';
import { MIC, MIC_ERROR, PCM, READY } from './channels.ts';
import { AUTO_STOPS, autoStopMs, levelOf, Quiet } from './level.ts';
import { MODES } from './punctuation.ts';
import { readState, Results, textBefore } from './results.ts';

export default {
  name: 'yanuo.asr',
  apply(ctx: MainContext) {
    const provider = textSetting(ctx.config, 'provider');
    const autoSend = toggleSetting(ctx.config, 'autoSend');
    const follow = toggleSetting(ctx.config, 'followMute');
    const mode = choiceSetting(ctx.config, 'punctuation', MODES);
    const autoStop = autoStopMs(choiceSetting(ctx.config, 'autoStop', AUTO_STOPS));   // 没有声音多少毫秒后自动结束；不自动结束时为 null
    const kb = ctx.relay.use('keyboard');
    const recognizer = ctx.relay.use('recognizer');
    const results = new Results();
    let session = Date.now();   // 最近一次识别的编号：从加载时的毫秒时间起，每次开始加 1
    let floor = session + 1;    // 仅采用编号不小于该值的结果
    let on = false;             // 语音输入进行中：所选识别服务正在识别
    let feeding = false;        // 语音输入进行中且所选识别服务需要音频：麦克风已打开，音频正在发送
    let quiet: Quiet | null = null;      // 这一次没有声音的计时；按住开始的、不自动结束的、识别服务不要音频的没有
    let awaiting: number | null = null;  // 说话已结束、结果尚未到齐的那一次的编号

    // 打开或关闭麦克风，并同步更新 feeding
    const mic = (open: boolean): void => {
      feeding = open;
      ctx.bus.send(MIC, open);
    };

    // 发布语音输入的状态：收音期间麦克风的音量和自动结束的倒计时，其余时候两项为 null
    const voice = (level: number | null = null, ending: DictationEnding | null = null): void => {
      chosen.serving()?.publish({ waits: true, level, ending });
    };

    // 不再收音：关闭麦克风，停止没有声音的计时；此前在收音时音量归为 null
    const quieten = (): void => {
      const was = on;
      on = false;
      mic(false);
      quiet = null;
      if (was) voice();
    };

    // 告知键盘等待结果的那一次已到齐(含失败、取消)
    const settle = (): void => {
      awaiting = null;
      kb.tell('dictationSettled');
    };

    // 开始语音输入，仅在登记为语音输入期间(所选识别服务可用)调用；hold = 由按住按键开始，期间不自动结束。
    // 所选识别服务的状态不符合约定时记录警告，通知键盘语音输入结束；该服务需要音频时才打开麦克风
    const start = (hold: boolean): void => {
      const state = readState(recognizer.state);
      if (!state) {
        ctx.log(`${provider}: the published state does not follow the recognizer contract`, 'warn');
        kb.tell('dictationEnded');
        settle();
        return;
      }
      session++;
      awaiting = null;
      recognizer.tell('begin', session);
      if (state.audio) mic(true);
      quiet = !hold && state.audio && autoStop !== null ? new Quiet(autoStop) : null;
      on = true;
    };

    // 说话结束：关闭麦克风，继续等待本次识别的结果
    const stop = (): void => {
      if (!on) return;
      quieten();
      awaiting = session;
      recognizer.tell('end', session);
    };

    // 放弃识别：关闭麦克风，取消此前各次识别(包括说话已结束、仍在等待结果的)，其结果均不采用；此前没有未放弃的识别时不发送取消
    const drop = (): void => {
      quieten();
      if (session >= floor) recognizer.tell('cancel', session);
      floor = session + 1;
      if (awaiting !== null) settle();
    };

    // 读取所选识别服务的状态(不可用时为 null)，按计算出的步骤执行；等待结果的那一次出完或失败时告知键盘
    const look = (): void => {
      const raw = chosen.running() ? recognizer.state : null;
      for (const step of results.read(raw, { session, floor, on, autoSend, mode, before: textBefore(kb.state) })) {
        switch (step.kind) {
          case 'dictated': kb.tell('dictated', step.text, step.final); break;
          case 'insert': kb.tell('insert', step.text); break;
          case 'send': kb.tell('act', { kind: 'send' }); break;
          case 'warn': ctx.log(`${provider}: ${step.text}`, 'warn'); break;
          case 'failed':
            quieten();
            ctx.log(`${provider} stopped recognizing`, 'warn');
            kb.tell('dictationEnded');
            settle();
            break;
        }
      }
      const state = readState(raw);
      if (awaiting !== null && state && (state.done === awaiting || state.failed === awaiting)) settle();
    };

    // 所选识别服务可用时登记为语音输入；该服务停止或登记转为待命时均按放弃识别处理
    const chosen = followChosen(ctx, {
      service: 'recognizer',
      remote: recognizer,
      provider,
      serve: () => serveDictation(ctx, { waits: true, start, stop, standby: drop }),
      stopped: drop,
    });
    recognizer.watch(look);
    look();

    // 键盘状态为空(输入法组件已关闭或停止)时按放弃识别处理；语音输入期间键盘状态显示未在语音输入时，按说话结束处理
    kb.watch(state => {
      if (state === null) drop();
      else if (on && state.dictating === false) stop();
    });

    // 麦克风的一帧：发送给所选识别服务，发布它的音量；连续没有声音满自动结束的时间时按说话结束处理并通知键盘
    ctx.bus.on(PCM, data => {
      const pcm = feeding ? frameBytes(data) : null;
      if (!pcm) return;
      recognizer.tell('audio', session, pcm);
      const level = levelOf(pcm);
      if (quiet?.frame(level, pcm.byteLength / ASR_BYTES_PER_SEC * 1000)) {
        ctx.log('no sound: stopped listening');
        stop();
        kb.tell('dictationEnded');
        return;
      }
      voice(level, quiet?.ending ?? null);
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

    if (follow) followMute(ctx, kb, () => chosen.serving()?.active === true);
    ctx.effect(() => drop);
  },
};
