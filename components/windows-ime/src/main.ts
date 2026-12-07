// Windows 输入法组件(独立进程)：一个外接输入引擎(远程服务 keyboard-engine)。methods.ts 的表里、系统里又启用着的输入法各是一种语言，
// 列在键盘的语言面板上。打字时开一个输入会话(tsf.ts：屏幕外的窗口占着 Windows 前台，按键交给 TSF)，候选并成一批给键盘(candidates.ts)；
// 会话期间按间隔处理窗口消息，输入法自己发生的变化、窗口失焦经状态里的 update 告诉键盘。

import type { CandidateSlice, KeyboardEngineResult, MainContext } from '@konkon-lab/foxpanel-sdk';
import { serveKeyboardEngine } from '../../_shared/keyboard-engine.ts';
import { errorText } from '../../_shared/util.ts';
import { CandidatePages, type PagedSnapshot } from './candidates.ts';
import { startOnClick } from './focus.ts';
import { virtualKey } from './keys.ts';
import { METHODS, type InputMethod } from './methods.ts';
import type { TsfInput } from './tsf.ts';

const EMPTY: PagedSnapshot = { composition: '', compositionCaret: 0, candidates: [], next: null, commit: '' };
const NOTHING: CandidateSlice = { items: [], next: null };
const POLL_MS = 30;   // 会话期间处理 Windows 消息的间隔(毫秒)

// 一次输入会话：一种输入法的 TSF 上下文和它的候选
interface Session {
  method: InputMethod;
  tsf: TsfInput;
  candidates: CandidatePages;
}

export default {
  name: 'yanuo.windows-ime',
  async apply(ctx: MainContext) {
    if (process.platform !== 'win32' || process.arch !== 'x64') {
      ctx.log('needs 64-bit Windows', 'warn');
      return;
    }
    // 这两个文件加载时就要 Windows 的原生库
    const { TsfInput, profileUsable } = await import('./tsf.ts');
    const { clickState } = await import('./input-window.ts');
    const methods = METHODS.filter(m => profileUsable(m.profile));
    if (methods.length === 0) {
      ctx.log(`none of the supported input methods is enabled in Windows: ${METHODS.map(m => m.name).join(', ')}`, 'warn');
      return;
    }
    const inputs = methods.map(({ id, name, short, lang }) => ({ id, name, short, lang }));

    let session: Session | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let current = EMPTY;                 // 给过键盘的最后一份输入状态
    let revision = Date.now() * 1000;    // 结果的序号：重启后也比之前的大

    function methodOf(input: string): InputMethod {
      const method = methods.find(m => m.id === input);
      if (!method) throw new Error(`没有 ${input} 这种输入法`);
      return method;
    }

    // 结束会话：归还前台，输入法里没打完的输入随之没了
    function end(): void {
      clearInterval(timer);
      timer = undefined;
      session?.tsf.close();
      session = undefined;
      current = EMPTY;
    }

    function result(state: PagedSnapshot, handled: boolean): KeyboardEngineResult {
      current = state;
      return { ...state, revision: ++revision, handled };
    }

    // 不是哪次调用的结果的变化：发布在状态里
    function publish(input: string, update: KeyboardEngineResult): void {
      serving.publish({ inputs, update: { ...update, input } });
    }

    // 调用出错：结束会话，键盘那边清空输入串，调用按失败回
    function fail(input: string, error: unknown): never {
      end();
      publish(input, result(EMPTY, true));
      throw error;
    }

    // 会话期间按间隔执行：处理窗口消息，输入状态变了、窗口失焦了告诉键盘
    function pump(): void {
      const s = session;
      if (!s) return;
      const input = s.method.id;
      try {
        if (!s.tsf.focused) {
          end();
          publish(input, result(EMPTY, true));
          return;
        }
        const next = s.candidates.read(s.tsf);
        if (next.commit || next.composition !== current.composition || next.compositionCaret !== current.compositionCaret
            || next.candidates !== current.candidates) publish(input, result(next, true));
      } catch (e) {
        end();
        ctx.log(`input session: ${errorText(e)}`, 'warn');
        publish(input, result(EMPTY, true));
      }
    }

    // 一个键：没有会话(或会话是别的输入法的、失焦了)时开一个，取得前台后交给输入法
    async function key(method: InputMethod, vk: number): Promise<KeyboardEngineResult> {
      try {
        if (session && (session.method !== method || !session.tsf.focused)) end();
        const s = session ??= { method, tsf: new TsfInput(method.profile), candidates: new CandidatePages(method) };
        const started = s.tsf.focused ? s.tsf.start() : await startOnClick(clickState, () => s.tsf.start(), () => session === s);
        if (session !== s) throw new Error('输入会话在等前台时结束了');
        if (!started) throw new Error('Windows 未授予输入焦点，请重新点键');
        const handled = s.tsf.press(vk);
        const state = result(s.candidates.read(s.tsf), handled);
        if (s.tsf.focused) timer ??= setInterval(pump, POLL_MS);
        return state;
      } catch (e) {
        return fail(method.id, e);
      }
    }

    // input 这种输入法在会话中的那一个；没有会话、是别的输入法的、失焦了时结束会话并返回 undefined
    function sessionOf(input: string): Session | undefined {
      if (session?.method.id === input && session.tsf.focused) return session;
      end();
      return undefined;
    }

    const serving = serveKeyboardEngine(ctx, {
      key: (input, code) => key(methodOf(input), virtualKey(code)),
      select(input, index) {
        const s = sessionOf(input);
        if (!s) return result(EMPTY, true);
        try {
          return result(s.candidates.select(s.tsf, index), true);
        } catch (e) {
          return fail(input, e);
        }
      },
      candidateSlice(input, after, limit) {
        const s = sessionOf(input);
        if (!s) return NOTHING;
        try {
          return s.candidates.more(s.tsf, after, state => publish(input, result(state, true)), limit);
        } catch (e) {
          return fail(input, e);
        }
      },
      cancel(input) {
        if (session?.method.id === input) {
          session.tsf.cancel();
          session.candidates.clear();
        }
        return result(EMPTY, true);
      },
      reset() {
        end();
        return result(EMPTY, true);
      },
    });
    serving.publish({ inputs, update: null });
    // 输入法组件关了、停了时发不出 reset：它的状态没了就结束会话
    ctx.effect(() => ctx.relay.use('keyboard').watch(state => { if (!state) end(); }));
    ctx.effect(() => end);
  },
};
