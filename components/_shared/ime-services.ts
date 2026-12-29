// 输入法组件规定的三个远程服务(output、dictation、translation)的提供侧：登记、发布状态，收到的调用收窄后交给组件自己的实现。
// 仅接受主进程组件的调用，忽略页面的调用；清单的 provides 中须声明对应名称。

import type { DictationState, MainContext, OutputPayload, OutputState, Serving, TranslationState } from '@konkon-lab/foxpanel-sdk';
import { processOnly } from './caller.ts';
import { isObject } from './util.ts';

// 一个发送目标
export interface Output {
  send(p: OutputPayload): void | Promise<void>;   // 发送
  live?: boolean;                                 // 同时接收自动发送和 PIN 的实时内容
  typing?(on: boolean): void;                     // 「正在输入」
  clear?(): void;                                 // 清除显示的内容
}

// 语音输入
export interface Dictation {
  waits: boolean;                // 每次停止后，结果到齐时调远程服务 keyboard 的 dictationSettled
  start(hold: boolean): void;    // 开始；hold = 由按住按键开始、松开时结束
  stop(): void;                  // 结束；未处于语音输入时调用亦不报错
  standby(): void;               // 该登记转为待命
}

// 调用方发来的一句收窄；格式不对时为 null
function readPayload(raw: unknown): OutputPayload | null {
  if (!isObject(raw)) return null;
  const { text, spoken, notify } = raw;
  return typeof text === 'string' && typeof spoken === 'string' ? { text, spoken, notify: notify === true } : null;
}

// 登记成一个发送目标，状态中声明支持的功能；忽略页面发起的调用
export function serveOutput(ctx: MainContext, output: Output): Serving<OutputState> {
  const serving = ctx.relay.serve('output', processOnly({
    send(raw) {
      const p = readPayload(raw);
      return p ? output.send(p) : undefined;
    },
    typing: on => output.typing?.(on === true),
    clear: () => output.clear?.(),
  }, 'ignore'));
  serving.publish({ live: output.live === true, typing: output.typing !== undefined, clear: output.clear !== undefined });
  return serving;
}

// 登记成语音输入，发布一份不在收音的状态；忽略页面发起的调用。登记转为待命(不再是生效的提供者)时调用 standby。
// 收音期间的音量和自动结束的倒计时由实现经返回的把手发布
export function serveDictation(ctx: MainContext, dictation: Dictation): Serving<DictationState> {
  const serving = ctx.relay.serve('dictation', processOnly({ start: hold => dictation.start(hold === true), stop: () => dictation.stop() }, 'ignore'));
  serving.watch(on => {
    if (!on) dictation.standby();
  });
  serving.publish({ waits: dictation.waits, level: null, ending: null });
  return serving;
}

// 登记成翻译：translate 返回译文，出错时抛出异常；页面发起的调用或非文本参数均返回失败
export function serveTranslation(ctx: MainContext, translate: (text: string) => string | Promise<string>): Serving<TranslationState> {
  const serving = ctx.relay.serve('translation', processOnly({
    translate(text) {
      if (typeof text !== 'string') throw new Error('参数无效');
      return translate(text);
    },
  }, 'refuse'));
  serving.publish({});
  return serving;
}
