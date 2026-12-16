// Windows 输入法组件(独立进程)：一个外接输入引擎(远程服务 keyboard-engine)。系统里启用着的输入法各是一种语言，列在键盘的语言面板上：
// 名单内的输入法(methods.ts，经实机验证)采用名单中的键位；设置 unlisted 打开时名单外的也列出，用通用键位、不保证可用。
// 打字时开一个输入会话(sessions.ts；tsf.ts：屏幕外窗口持有 Windows 前台，按键作为真实按键发送给该窗口)；
// 输入法自己发生的变化、窗口失焦经状态里的 update 告诉键盘。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { serveKeyboardEngine } from '../../_shared/keyboard-engine.ts';
import { resolveMethods } from './methods.ts';
import { inputSessions } from './sessions.ts';

export default {
  name: 'yanuo.windows-ime',
  async apply(ctx: MainContext) {
    if (process.platform !== 'win32' || process.arch !== 'x64') {
      ctx.log('needs 64-bit Windows', 'warn');
      return;
    }
    // 这两个文件加载时就要 Windows 的原生库
    const { TsfInput, usableInputs } = await import('./tsf.ts');
    const { clickState } = await import('./input-window.ts');
    const unlisted = ctx.config['unlisted'] === true;
    const methods = resolveMethods(usableInputs(), unlisted);
    if (methods.length === 0) {
      ctx.log(unlisted ? 'no usable input method is enabled in Windows' : 'no verified input method is enabled in Windows', 'warn');
      return;
    }
    const loose = methods.filter(m => !m.verified);
    if (loose.length > 0) ctx.log(`not on the verified list, using generic keys: ${loose.map(m => m.name).join(', ')}`);
    const inputs = methods.map(({ id, name, short, lang }) => ({ id, name, short, lang }));

    const sessions = inputSessions(methods, {
      open: method => new TsfInput(method.profile),
      click: clickState,
      publish: update => serving.publish({ inputs, update }),
      warn: text => ctx.log(text, 'warn'),
      every(run, ms) {
        const timer = setInterval(run, ms);
        return () => clearInterval(timer);
      },
    });
    const serving = serveKeyboardEngine(ctx, sessions);
    serving.publish({ inputs, update: null });
    // 输入法组件停用或停止时无法发送 reset：其状态消失时结束会话
    ctx.effect(() => ctx.relay.use('keyboard').watch(state => { if (!state) sessions.end(); }));
    ctx.effect(() => sessions.end);
  },
};
