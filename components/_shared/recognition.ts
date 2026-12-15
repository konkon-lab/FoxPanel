// 语音输入组件定的远程服务 recognizer 的提供侧：登记、发布状态，把一次次识别(begin 给的编号)分开，
// 收到的调用收窄后交给组件自己的实现，实现出的结果按约定写进状态。只收主进程组件发的调用。清单的 provides 里要写 recognizer。

import type { Caller, MainContext, RecognizerState, Serving } from '@konkon-lab/foxpanel-sdk';
import { fromProcess } from './ime-services.ts';
import { frameBytes } from './pcm.ts';
import { errorText } from './util.ts';

// 一次识别里，实现往回交的
export interface Hearing {
  text(text: string, final: boolean): void;   // 出了一条结果；去掉首尾空白后是空的不发布
  failed(): void;                              // 自己停了、没法开始；可以在 listen 返回之前调
}

// 一次识别里，语音输入组件送来的
export interface Listening {
  audio(pcm: Uint8Array<ArrayBuffer>): void;
  end(): void;      // 说完了；结果可以在这之后才出
  cancel(): void;   // 不要了
}

// 什么都不做的 Listening：listen 里调了 failed() 之后返回它
export const NOT_LISTENING: Listening = { audio: () => undefined, end: () => undefined, cancel: () => undefined };

// 一次识别
interface Run {
  session: number;              // begin 给的编号
  listening: Listening | null;  // 收音频时实现给的；listen 返回之前、说完或作废之后为 null
  over: boolean;                // 作废：结果不发布(取消了、实现自己停了)
}

// 编号：安全正整数才算，别的为 null
const sessionOf = (raw: unknown): number | null => (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null);

// 登记成要音频的识别服务(状态的 audio 为真)：每次识别调一次 listen，它用 hearing 交结果，返回的 Listening 收这一次的音频、说完和取消。
// 页面发的调用、编号不是安全正整数的调用丢掉；组件卸载时取消收音频的那一次
export function serveRecognizer(ctx: MainContext, listen: (hearing: Hearing) => Listening): Serving<RecognizerState> {
  let state: RecognizerState = { audio: true, seq: 0, session: 0, text: '', final: false, failed: 0 };
  let recording: Run | null = null;   // 收音频的那一次(begin 过、还没 end)，同时最多一个
  let latest = 0;                     // 最近一次 begin 的编号
  let dropped = 0;                    // 不要了的上限：编号不大于它的结果不发布

  const publish = (next: RecognizerState): void => {
    state = next;
    serving.publish(next);
  };

  // 这一次作废；它在收音频时告诉实现不要了
  const discard = (run: Run): void => {
    run.over = true;
    const listening = run.listening;
    run.listening = null;
    if (recording === run) recording = null;
    listening?.cancel();
  };

  // 这一次没法识别：它的音频和结果到此为止；没被取消的写进状态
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
  serving.publish(state);
  ctx.effect(() => () => { if (recording) discard(recording); });
  return serving;
}
