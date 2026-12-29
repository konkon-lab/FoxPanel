// 远程服务 keyboard 收到的调用：参数是别的组件和页面发来的，在这里收窄后交给键盘流程。

import type { Caller, CandidateSlice, KeyboardAction, KeyboardCalls, Served } from '@konkon-lab/foxpanel-sdk';
import { candidateRange } from '../../_shared/keyboard-engine.ts';
import { parseAction } from './actions.ts';

// 这里用到的键盘流程
export interface KeyboardEntry {
  candidateSlice(after: number, limit: number): Promise<CandidateSlice>;
  act(a: KeyboardAction): Promise<void>;
  dictated(text: string, final: boolean): void;
  dictationEnded(): void;
  dictationSettled(): void;
}

// dictation = 生效的语音输入提供方的组件 id(没有时为 null)。格式错误的操作和文字予以忽略，续取候选的参数无效时返回失败；
// 识别结果、语音输入结束和结果到齐仅接受该提供方发送的，忽略页面和其他组件发送的
export function keyboardCalls(kb: KeyboardEntry, dictation: () => string | null): Served<KeyboardCalls> {
  const fromInput = (caller: Caller): boolean => caller.where === 'process' && caller.component === dictation();
  return {
    candidateSlice(_caller, after, limit) {
      const range = candidateRange(after, limit);
      if (!range) throw new Error('参数无效');
      return kb.candidateSlice(range.after, range.limit);
    },
    act(_caller, a) {
      const action = parseAction(a);
      return action ? kb.act(action) : undefined;
    },
    insert: (_caller, text) => (typeof text === 'string' ? kb.act({ kind: 'text', text }) : undefined),
    dictated(caller, text, final) {
      if (fromInput(caller) && typeof text === 'string') kb.dictated(text, final === true);
    },
    dictationEnded(caller) {
      if (fromInput(caller)) kb.dictationEnded();
    },
    dictationSettled(caller) {
      if (fromInput(caller)) kb.dictationSettled();
    },
  };
}
