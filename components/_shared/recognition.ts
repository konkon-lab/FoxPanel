// 识别服务的约定(平台的能力约定，远程服务 recognizer)的提供侧：登记、发布状态，将各次识别(以 begin 给出的编号区分)分开处理，
// 收到的调用收窄后交给组件自己的实现，实现出的结果按约定写进状态。仅接受主进程组件的调用；清单的 provides 须声明 recognizer。

import type { Caller, MainContext, RecognizerState, Serving } from '@konkon-lab/foxpanel-sdk';
import { fromProcess } from './caller.ts';
import { frameBytes } from './pcm.ts';
import { errorText } from './util.ts';

// 一次识别中，实现向调用方返回结果的接口
export interface Hearing {
  text(text: string, final: boolean): void;   // 产生一条结果；去除首尾空白后为空时不发布
  failed(): void;                              // 实现自行停止或无法开始；可以在 listen 返回之前调
}

// 一次识别中，语音输入组件传入的内容
export interface Listening {
  audio(pcm: Uint8Array<ArrayBuffer>): void;
  end(): void;      // 语音结束；结果可在此之后产生
  cancel(): void;   // 取消本次识别
}

// 什么都不做的 Listening：listen 里调了 failed() 之后返回它
export const NOT_LISTENING: Listening = { audio: () => undefined, end: () => undefined, cancel: () => undefined };

// 一次识别
interface Run {
  session: number;              // begin 给的编号
  listening: Listening | null;  // 接收音频期间由实现提供；listen 返回前、语音结束或作废后为 null
  over: boolean;                // 作废：结果不发布(已取消或实现自行停止)
}

// 编号：安全正整数才算，别的为 null
const sessionOf = (raw: unknown): number | null => (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null);

// 登记成要音频的识别服务(状态的 audio 为真)：每次识别调一次 listen，实现通过 hearing 提交结果，返回的 Listening 接收本次识别的音频、结束和取消。
// 页面发的调用、编号非安全正整数的调用予以忽略；登记转为待命、组件卸载时取消正在接收音频的识别
export function serveRecognizer(ctx: MainContext, listen: (hearing: Hearing) => Listening): Serving<RecognizerState> {
  let state: RecognizerState = { audio: true, seq: 0, session: 0, text: '', final: false, failed: 0 };
  let recording: Run | null = null;   // 正在接收音频的识别(已 begin、尚未 end)，同时最多一个
  let latest = 0;                     // 最近一次 begin 的编号
  let dropped = 0;                    // 已取消编号的上限：编号不大于它的结果不发布

  const publish = (next: RecognizerState): void => {
    state = next;
    serving.publish(next);
  };

  // 作废本次识别；正在接收音频时通知实现取消
  const discard = (run: Run): void => {
    run.over = true;
    const listening = run.listening;
    run.listening = null;
    if (recording === run) recording = null;
    listening?.cancel();
  };

  // 本次识别失败：停止接收其音频和结果；没被取消的写进状态
  const fail = (run: Run): void => {
    if (run.over) return;
    run.over = true;
    run.listening = null;
    if (recording === run) recording = null;
    if (run.session > dropped) publish({ ...state, failed: run.session });
  };

  const hearingOf = (run: Run): Hearing => ({
    text(text, final) {
      if (run.over || run.session <= dropped || !text.trim()) return;
      publish({ ...state, seq: state.seq + 1, session: run.session, text, final });
    },
    failed: () => fail(run),
  });

  // 收到的调用里的编号；页面发的、编号不合格的为 null
  const from = (caller: Caller, raw: unknown): number | null => (fromProcess(caller) ? sessionOf(raw) : null);

  const serving = ctx.relay.serve('recognizer', {
    begin(caller, raw) {
      const session = from(caller, raw);
      if (session === null) return;
      if (recording) discard(recording);
      if (session <= dropped) {
        ctx.log(`begin ${session} ignored: sessions up to ${dropped} were cancelled`, 'warn');
        publish({ ...state, failed: session });
        return;
      }
      latest = session;
      const run: Run = { session, listening: null, over: false };
      recording = run;
      try {
        const listening = listen(hearingOf(run));
        if (!run.over) run.listening = listening;
      } catch (e) {
        ctx.log(`cannot start recognizing: ${errorText(e)}`, 'error');
        fail(run);
      }
    },
    audio(caller, raw, data) {
      const run = recording;
      if (!run || run.session !== from(caller, raw)) return;
      const pcm = frameBytes(data);
      if (pcm) run.listening?.audio(pcm);
    },
    end(caller, raw) {
      const run = recording;
      if (!run || run.session !== from(caller, raw)) return;
      const listening = run.listening;
      recording = null;
      run.listening = null;
      listening?.end();
    },
    cancel(caller, raw) {
      const session = from(caller, raw);
      if (session === null) return;
      dropped = Math.max(dropped, Math.min(session, latest));
      if (recording && recording.session <= dropped) discard(recording);
    },
  });
  // 登记转为待命：选用的是别的识别服务，使用方的取消送不到本组件，自行取消正在接收音频的识别
  serving.watch(active => { if (!active && recording) discard(recording); });
  serving.publish(state);
  ctx.effect(() => () => { if (recording) discard(recording); });
  return serving;
}
