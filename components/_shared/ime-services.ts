// 输入法组件规定的三个远程服务(output、dictation、translation)的提供侧：登记、发布状态，收到的调用收窄后交给组件自己的实现。
// 仅接受主进程组件的调用，忽略页面的调用；清单的 provides 中须声明对应名称。

import type { Caller, DictationState, MainContext, OutputPayload, OutputState, Serving, TranslationState } from '@konkon-lab/foxpanel-sdk';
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
  start(): void;      // 语音输入按钮按下
  stop(): void;       // 再次按下；未处于语音输入时调用亦不报错
  standby?(): void;   // 该登记转为待命；未提供时调用 stop
}

// 等待结果的调用并非来自主进程组件时返回的错误
export const PROCESS_ONLY = '仅接受主进程组件的调用';

// 调用是主进程组件发的(面板页面、媒体页面发的不算)
export const fromProcess = (caller: Caller): boolean => caller.where === 'process';

// 调用方发来的一句收窄；格式不对时为 null
function readPayload(raw: unknown): OutputPayload | null {
  if (!isObject(raw)) return null;
  const { text, spoken, notify } = raw;
  return typeof text === 'string' && typeof spoken === 'string' ? { text, spoken, notify: notify === true } : null;
}

// 登记成一个发送目标，状态中声明支持的功能；忽略页面发起的调用
export function serveOutput(ctx: MainContext, output: Output): Serving<OutputState> {
  const serving = ctx.relay.serve('output', {
    send(caller, raw) {
      const p = fromProcess(caller) ? readPayload(raw) : null;
      return p ? output.send(p) : undefined;
    },
    typing(caller, on) {
      if (fromProcess(caller)) output.typing?.(on === true);
    },
    clear(caller) {
      if (fromProcess(caller)) output.clear?.();
    },
  });
  serving.publish({ live: output.live === true, typing: output.typing !== undefined, clear: output.clear !== undefined });
  return serving;
}

// 登记成语音输入；忽略页面发起的调用。登记转为待命(同名提供者中另有组件优先)时调用 standby，未提供时调用 stop
export function serveDictation(ctx: MainContext, dictation: Dictation): Serving<DictationState> {
  const serving = ctx.relay.serve('dictation', {
    start(caller) {
      if (fromProcess(caller)) dictation.start();
    },
    stop(caller) {
      if (fromProcess(caller)) dictation.stop();
    },
  });
  serving.watch(on => {
    if (on) return;
    if (dictation.standby) dictation.standby();
    else dictation.stop();
  });
  serving.publish({});
  return serving;
}

// 登记成翻译：translate 返回译文，出错时抛出异常；页面发起的调用或非文本参数均返回失败
export function serveTranslation(ctx: MainContext, translate: (text: string) => string | Promise<string>): Serving<TranslationState> {
  const serving = ctx.relay.serve('translation', {
    translate(caller, text) {
      if (!fromProcess(caller)) throw new Error(PROCESS_ONLY);
      if (typeof text !== 'string') throw new Error('参数无效');
      return translate(text);
    },
  });
  serving.publish({});
  return serving;
}
