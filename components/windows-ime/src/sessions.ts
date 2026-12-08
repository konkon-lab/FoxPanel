// 输入会话：外接输入引擎各调用的实现。打字时给当前的输入法开一个输入上下文，候选并成一批给键盘(candidates.ts)；
// 会话期间按间隔处理窗口消息，输入法自己发生的变化、窗口失焦作为不属于哪次调用的变化交出去。
// 一次只有一个会话；调用出错(含按键没法确定到了输入法)、失焦、换了输入法时结束。不加载原生库。

import type { CandidateSlice, KeyboardEngineResult, KeyboardEngineUpdate, KeyCode } from '@konkon-lab/foxpanel-sdk';
import type { KeyboardEngine } from '../../_shared/keyboard-engine.ts';
import { errorText } from '../../_shared/util.ts';
import { CandidatePages, type PagedSnapshot } from './candidates.ts';
import { startOnClick, type ClickState } from './focus.ts';
import { virtualKey } from './keys.ts';
import type { InputMethod } from './methods.ts';
import type { TsfInput } from './tsf.ts';

const EMPTY: PagedSnapshot = { composition: '', compositionCaret: 0, candidates: [], next: null, commit: '' };
const NOTHING: CandidateSlice = { items: [], next: null };
const POLL_MS = 30;   // 会话期间处理 Windows 消息的间隔(毫秒)

// 一种输入法的输入上下文
export type SessionInput = Pick<TsfInput, 'start' | 'press' | 'read' | 'cancel' | 'close' | 'focused'>;

// 会话用到的外面的东西
export interface SessionHost {
  open(method: InputMethod): SessionInput;            // 给一种输入法开输入上下文
  click: ClickState;                                  // 桌面这一刻的鼠标和前台
  publish(update: KeyboardEngineUpdate): void;        // 不属于哪次调用的变化
  warn(text: string): void;                           // 记一条警告
  every(run: () => void, ms: number): () => void;     // 按间隔执行，返回停下它的函数
}

// 外接输入引擎的各调用，加上从外面结束会话的 end
export interface InputSessions extends KeyboardEngine {
  end(): void;
}

// 一次输入会话：一种输入法的输入上下文和它的候选
interface Session {
  method: InputMethod;
  input: SessionInput;
  candidates: CandidatePages;
}

export function inputSessions(methods: readonly InputMethod[], host: SessionHost): InputSessions {
  let session: Session | undefined;
  let stop: (() => void) | undefined;  // 停下按间隔的处理
  let current = EMPTY;                 // 给过键盘的最后一份输入状态
  let revision = Date.now() * 1000;    // 结果的序号：重启后也比之前的大

  function methodOf(input: string): InputMethod {
    const method = methods.find(m => m.id === input);
    if (!method) throw new Error(`没有 ${input} 这种输入法`);
    return method;
  }

  // 结束会话：归还前台，输入法里没打完的输入随之没了
  function end(): void {
    stop?.();
    stop = undefined;
    const ended = session;
    session = undefined;
    current = EMPTY;
    ended?.input.close();
  }

  function result(state: PagedSnapshot, handled: boolean): KeyboardEngineResult {
    current = state;
    return { ...state, revision: ++revision, handled };
  }

  // 调用出错：结束会话，键盘那边清空输入串，调用按失败回
  function fail(input: string, error: unknown): never {
    end();
    host.publish({ ...result(EMPTY, true), input });
    throw error;
  }

  // 会话期间按间隔执行：处理窗口消息，输入状态变了、窗口失焦了告诉键盘
  function poll(): void {
    const s = session;
    if (!s) return;
    const input = s.method.id;
    try {
      if (!s.input.focused) {
        end();
        host.publish({ ...result(EMPTY, true), input });
        return;
      }
      const next = s.candidates.read(s.input);
      if (next.commit || next.composition !== current.composition || next.compositionCaret !== current.compositionCaret
          || next.candidates !== current.candidates) host.publish({ ...result(next, true), input });
    } catch (e) {
      end();
      host.warn(`input session: ${errorText(e)}`);
      host.publish({ ...result(EMPTY, true), input });
    }
  }

  // 一个键：没有会话(或会话是别的输入法的、失焦了)时开一个，取得前台后交给输入法
  async function key(method: InputMethod, code: KeyCode): Promise<KeyboardEngineResult> {
    try {
      if (session && (session.method !== method || !session.input.focused)) end();
      const s = session ??= { method, input: host.open(method), candidates: new CandidatePages(method) };
      const started = s.input.focused ? s.input.start() : await startOnClick(host.click, () => s.input.start(), () => session === s);
      if (session !== s) throw new Error('输入会话在等前台时结束了');
      if (!started) throw new Error('Windows 未授予输入焦点，请重新点键');
      const handled = s.input.press(virtualKey(code));
      const state = result(s.candidates.read(s.input), handled);
      if (s.input.focused) stop ??= host.every(poll, POLL_MS);
      return state;
    } catch (e) {
      return fail(method.id, e);
    }
  }

  // input 这种输入法在会话中的那一个；没有会话、是别的输入法的、失焦了时结束会话并返回 undefined
  function sessionOf(input: string): Session | undefined {
    if (session?.method.id === input && session.input.focused) return session;
    end();
    return undefined;
  }

  return {
    key: (input, code) => key(methodOf(input), code),
    select(input, index) {
      const s = sessionOf(input);
      if (!s) return result(EMPTY, true);
      try {
        return result(s.candidates.select(s.input, index), true);
      } catch (e) {
        return fail(input, e);
      }
    },
    candidateSlice(input, after, limit) {
      const s = sessionOf(input);
      if (!s) return NOTHING;
      try {
        return s.candidates.more(s.input, after, state => host.publish({ ...result(state, true), input }), limit);
      } catch (e) {
        return fail(input, e);
      }
    },
    cancel(input) {
      const s = sessionOf(input);
      if (!s) return result(EMPTY, true);
      try {
        s.input.cancel();
        s.candidates.clear();
        return result(EMPTY, true);
      } catch (e) {
        return fail(input, e);
      }
    },
    reset() {
      end();
      return result(EMPTY, true);
    },
    end,
  };
}
