// 输入法组件规定的远程服务 keyboard-engine(外接输入引擎)的提供侧：登记，收到的调用收窄后交给组件自己的实现。
// 仅接受主进程组件的调用，清单的 provides 须声明 keyboard-engine。续取候选参数的收窄，输入法组件接收页面调用时亦使用。

import type { Caller, CandidateSlice, KeyboardEngineResult, KeyboardEngineState, KeyCode, MainContext, Serving } from '@konkon-lab/foxpanel-sdk';
import { fromProcess, PROCESS_ONLY } from './ime-services.ts';
import { isKeyCode } from './keyboard.ts';
import { errorText } from './util.ts';

// 单次续取候选的数量上限
export const MAX_SLICE = 200;

// 参数格式无效时返回的错误
const BAD_ARGUMENT = '参数无效';

// v 是候选的标识或续取的位置：非负整数
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

// v 是引擎里的语言 id
export const isInputId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(v);

// 续取候选的参数：after 须为非负整数；limit 须为正整数，省略时为 MAX_SLICE，超出时取 MAX_SLICE；不合法时为 null
export function candidateRange(after: unknown, limit: unknown = MAX_SLICE): { after: number; limit: number } | null {
  if (!isIndex(after) || !isIndex(limit) || limit < 1) return null;
  return { after, limit: Math.min(limit, MAX_SLICE) };
}

// 一个外接输入引擎：各方法的含义同 SDK 的 KeyboardEngineCalls，参数已经收窄
export interface KeyboardEngine {
  key(input: string, code: KeyCode): KeyboardEngineResult | Promise<KeyboardEngineResult>;
  select(input: string, index: number): KeyboardEngineResult | Promise<KeyboardEngineResult>;
  candidateSlice(input: string, after: number, limit: number): CandidateSlice | Promise<CandidateSlice>;
  cancel(input: string): KeyboardEngineResult | Promise<KeyboardEngineResult>;
  reset(): KeyboardEngineResult | Promise<KeyboardEngineResult>;
}

// 登记成外接输入引擎：页面发起的调用、格式无效的参数返回失败；登记转为待命(同名提供者中另有组件优先)时结束会话。
// 状态(提供哪些语言、自己发生的变化)由组件用返回的把手发布
export function serveKeyboardEngine(ctx: MainContext, engine: KeyboardEngine): Serving<KeyboardEngineState> {
  const inputOf = (caller: Caller, input: unknown): string => {
    if (!fromProcess(caller)) throw new Error(PROCESS_ONLY);
    if (!isInputId(input)) throw new Error(BAD_ARGUMENT);
    return input;
  };
  const serving = ctx.relay.serve('keyboard-engine', {
    key(caller, input, code) {
      const id = inputOf(caller, input);
      if (!isKeyCode(code)) throw new Error(BAD_ARGUMENT);
      return engine.key(id, code);
    },
    select(caller, input, index) {
      const id = inputOf(caller, input);
      if (!isIndex(index)) throw new Error(BAD_ARGUMENT);
      return engine.select(id, index);
    },
    candidateSlice(caller, input, after, limit) {
      const id = inputOf(caller, input);
      const range = candidateRange(after, limit);
      if (!range) throw new Error(BAD_ARGUMENT);
      return engine.candidateSlice(id, range.after, range.limit);
    },
    cancel: (caller, input) => engine.cancel(inputOf(caller, input)),
    reset(caller) {
      if (!fromProcess(caller)) throw new Error(PROCESS_ONLY);
      return engine.reset();
    },
  });
  serving.watch(active => {
    if (active) return;
    void Promise.resolve().then(() => engine.reset()).catch((e: unknown) => ctx.log(`keyboard-engine reset: ${errorText(e)}`, 'warn'));
  });
  return serving;
}
