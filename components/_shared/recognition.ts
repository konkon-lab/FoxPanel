// 识别服务的约定(平台的能力约定，远程服务 recognizer)的提供侧：登记、发布状态，将各次识别(以 begin 给出的编号区分)分开处理，
// 收到的调用收窄后交给组件自己的实现，实现出的结果按约定写进状态。仅接受主进程组件的调用；清单的 provides 须声明 recognizer。

import type { MainContext, RecognizerState, Serving } from '@konkon-lab/foxpanel-sdk';
import { processOnly } from './caller.ts';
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
  // 语音结束；结果可在此之后产生。返回的 promise 在本次识别的工作全部结束时完成，完成之前仍会告知取消；没有返回时不再告知
  end(): void | Promise<void>;
  cancel(): void;   // 取消本次识别：尚未进行的工作不必再做
}

// 什么都不做的 Listening：listen 里调了 failed() 之后返回它
export const NOT_LISTENING: Listening = { audio: () => undefined, end: () => undefined, cancel: () => undefined };

// 一次识别
interface Run {
  session: number;              // begin 给的编号
  listening: Listening | null;  // 接收音频和等待结果期间由实现提供；listen 返回前、全部工作结束或作废后为 null
  over: boolean;                // 作废：结果不发布(已取消或实现自行停止)
}

// 编号：安全正整数才算，别的为 null
const sessionOf = (raw: unknown): number | null => (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null);

// 登记成要音频的识别服务(状态的 audio 为真)：每次识别调一次 listen，实现通过 hearing 提交结果，返回的 Listening 接收本次识别的音频、结束和取消。
// 页面发的调用、编号非安全正整数的调用予以忽略；登记转为待命时取消正在接收音频的识别，组件卸载时连同等待结果的各次一并取消
export function serveRecognizer(ctx: MainContext, listen: (hearing: Hearing) => Listening): Serving<RecognizerState> {
  let state: RecognizerState = { audio: true, seq: 0, session: 0, text: '', final: false, failed: 0, done: 0 };
  let recording: Run | null = null;   // 正在接收音频的识别(已 begin、尚未 end)，同时最多一个
  const waiting = new Set<Run>();     // 等待结果的各次(已 end、实现的工作尚未结束)
  let latest = 0;                     // 最近一次 begin 的编号
  let dropped = 0;                    // 已取消编号的上限：编号不大于它的结果不发布

  const publish = (next: RecognizerState): void => {
    state = next;
    serving.publish(next);
  };

  // 仍可取消的各次：等待结果的和正在接收音频的
  const current = (): Run[] => (recording ? [...waiting, recording] : [...waiting]);

  // 实现与本次识别不再有往来：不再交给它音频，也不再告知结束和取消
  const release = (run: Run): void => {
    run.listening = null;
    if (recording === run) recording = null;
    waiting.delete(run);
  };

  // 作废本次识别，并通知实现取消
  const discard = (run: Run): void => {
    run.over = true;
    const listening = run.listening;
    release(run);
    listening?.cancel();
  };

  // 本次识别失败：停止接收其音频和结果；没被取消的写进状态
  const fail = (run: Run): void => {
    if (run.over) return;
    run.over = true;
    release(run);
    if (run.session > dropped) publish({ ...state, failed: run.session });
  };

  // 本次识别 end 之后的工作全部结束：与实现不再往来；没有作废的把编号写进状态的 done
  const finish = (run: Run): void => {
    release(run);
    if (!run.over && run.session > dropped) publish({ ...state, done: run.session });
  };

  // 等待实现完成本次识别余下的工作，期间仍可取消；工作出错按识别失败处理，已作废的一次出错时忽略
  const wait = async (run: Run, work: Promise<void>): Promise<void> => {
    waiting.add(run);
    try {
      await work;
    } catch (e) {
      if (!run.over) {
        ctx.log(`cannot finish recognizing: ${errorText(e)}`, 'error');
        fail(run);
      }
    }
    finish(run);
  };

  const hearingOf = (run: Run): Hearing => ({
    text(text, final) {
      if (run.over || run.session <= dropped || !text.trim()) return;
      publish({ ...state, seq: state.seq + 1, session: run.session, text, final });
    },
    failed: () => fail(run),
  });

  const serving = ctx.relay.serve('recognizer', processOnly({
    begin(raw) {
      const session = sessionOf(raw);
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
    audio(raw, data) {
      const run = recording;
      if (!run || run.session !== sessionOf(raw)) return;
      const pcm = frameBytes(data);
      if (pcm) run.listening?.audio(pcm);
    },
    end(raw) {
      const run = recording;
      if (!run || run.session !== sessionOf(raw)) return;
      recording = null;
      const work = run.listening?.end();
      if (work) void wait(run, work);
      else finish(run);
    },
    cancel(raw) {
      const session = sessionOf(raw);
      if (session === null) return;
      dropped = Math.max(dropped, Math.min(session, latest));
      for (const run of current()) if (run.session <= dropped) discard(run);
    },
  }, 'ignore'));
  // 登记转为待命：选用的是别的识别服务，使用方的取消送不到本组件，自行取消正在接收音频的识别
  serving.watch(active => { if (!active && recording) discard(recording); });
  serving.publish(state);
  ctx.effect(() => () => current().forEach(discard));
  return serving;
}
