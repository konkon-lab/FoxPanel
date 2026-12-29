// 九宫格键盘：自己画键的布局组件。中间三行三列是分词键和八个字母键，左边一列是标点(一屏四个，按住上下拖动显示其余的)、
// 输入法给出可选读法时换为这些读法，右边一列退格、重输、0，
// 最下面一行是语言键、数字页的开关、空格、模式键、回车。配色用面板公共的 .card 和 .key(与全键盘相同，随皮肤和深色模式变化)。
// 键区的宽高比是固定的：按插槽高度计算宽度并上报根组件(ctx.slot.prefer)，根组件未采纳时在插槽内居中。

import { watchEffect } from 'vue';
import type { KeyboardAction, KeyCode, PageContext, Text } from '@konkon-lab/foxpanel-sdk';
import { keyHold } from '../../_shared/key-hold.ts';
import { KEY_NAMES } from '../../_shared/key-names.ts';
import { spaceHold } from '../../_shared/space-hold.ts';
import { T9_DIGITS, T9_GROUPS } from '../../_shared/t9-keys.ts';

const BOARD_WIDTH = 167;   // 键区的宽(高是 100 时)

// 中间九个键：[键上的字, 右上角的数字, 发给输入法的键位]，自左而右、自上而下
const MAIN: readonly (readonly [label: string, digit: string, code: KeyCode])[] = [
  ['分词', '1', 'Quote'],
  ...T9_DIGITS.map(digit => [T9_GROUPS[digit].letters, digit, T9_GROUPS[digit].code] as const),
];
// 左边一列的标点：直接插入，自上而下每 SIDE_ROWS 个一屏
const PUNCT = ['，', '。', '？', '！', '、', '：', '；', '……', '“', '”', '（', '）', '～', '——', '《', '》', '@', '#', '&', '*'];
const SIDE_ROWS = 4;   // 左边一列一屏显示的键数

// 回车键的读屏名字，其余各键取自 KEY_NAMES
const ENTER_NAME: Text = { 'zh-Hans': '回车', 'zh-Hant': 'Enter', ja: 'Enter', en: 'Enter', ko: 'Enter' };

const BACK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-7-7z"/><path d="m12 9 6 6m0-6-6 6"/></svg>';
const ENTER_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 5v7a3 3 0 0 1-3 3H5"/><path d="m9 11-4 4 4 4"/></svg>';

// --u = 键区高度的 1%：键区宽 BOARD_WIDTH、高 100，在插槽里取放得下的最大值；字号按它算。
// 底色、边框、圆角和按下样式均来自公共的 .card 和 .key，此处仅负责布局和文字
const CSS = `
.t9 {
  container-type: size;
  display: flex;
  align-items: center;
  justify-content: center;
}
.t9 .t9-board {
  --u: min(1cqh, calc(100cqw / ${BOARD_WIDTH}));
  flex: 0 0 auto;
  box-sizing: border-box;
  width: calc(var(--u) * ${BOARD_WIDTH});
  height: calc(var(--u) * 100);
  padding: 10px;
  display: grid;
  grid-template-columns: 190fr 247fr 247fr 247fr 190fr;
  grid-template-rows: repeat(4, 1fr);
  gap: var(--gap);
}
.t9 .t9-key {
  position: relative;
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: calc(var(--u) * 6.4);
  font-weight: 500;
  line-height: 1;
}
.t9 .t9-key:disabled {
  opacity: 0.45;
}
.t9 .t9-key.on {
  color: var(--accent);
  background: var(--accent-soft);
}
.t9 .t9-key.held {
  color: var(--accent);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 2px var(--accent);
}
.t9 .t9-digit {
  position: absolute;
  top: calc(var(--u) * 1.4);
  right: calc(var(--u) * 2);
  font-size: calc(var(--u) * 3.4);
  font-weight: 400;
  color: var(--sub);
}
.t9 .t9-key svg {
  width: calc(var(--u) * 8.5);
  height: calc(var(--u) * 8.5);
}
.t9 .t9-side {
  grid-area: 1 / 1 / span 3 / auto;
  position: relative;
  min-height: 0;
}
.t9 .t9-list {
  height: 100%;
  overflow-y: auto;
  scrollbar-width: none;
  display: flex;
  flex-direction: column;
  gap: var(--gap);
}
.t9 .t9-list .t9-key {
  flex: 0 0 calc((100% - var(--gap) * ${SIDE_ROWS - 1}) / ${SIDE_ROWS});
}
.t9 .t9-spell {
  font-size: calc(var(--u) * 5.8);
}
.t9 .t9-bar {
  position: absolute;
  right: -4px;
  width: 2px;
  border-radius: 1px;
  background: var(--accent);
  opacity: 0.55;
  pointer-events: none;
}
.t9 .t9-bottom {
  grid-area: 4 / 1 / auto / -1;
  min-width: 0;
  display: flex;
  gap: var(--gap);
}
.t9 .t9-bottom .t9-key {
  flex: 190 1 0;
}
.t9 .t9-bottom .t9-page,
.t9 .t9-bottom .t9-mode {
  flex-grow: 183;
}
.t9 .t9-bottom .t9-space {
  flex-grow: 378;
}
.t9 .t9-pair {
  font-size: calc(var(--u) * 5.2);
  color: var(--sub);
}
.t9 .t9-pair b {
  font-weight: 500;
}
.t9 .t9-pair b.cur {
  color: var(--text);
  font-weight: 600;
}
.t9 .t9-lang small {
  margin-left: calc(var(--u) * 0.8);
  font-size: calc(var(--u) * 4);
}
`;

// 建一个元素：className 为空串时不设类名，不给 text 时没有文字
function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

export default {
  name: 'yanuo.layout-t9',
  inject: ['kb', 'i18n', 'keys'],
  apply(ctx: PageContext) {
    const kb = ctx.kb;
    const act = (a: KeyboardAction): void => kb.act(a);
    // repeat = 按住连发的
    const typeKey = (code: KeyCode, repeat = false): void => act({ kind: 'key', code, shift: false, ...(repeat ? { repeat } : {}) });
    const insert = (text: string): void => act({ kind: 'text', text });

    ctx.effect(() => ctx.slot.mount(el => {
      // 按住连发，松开或移出键区时停
      const { press: hold, release } = keyHold();
      // 一个键：公共的 key 类提供底色、圆角和按下样式；own 是该键自己的类
      const key = (own: string, press: () => void, text?: string): HTMLButtonElement => {
        const b = make('button', `key t9-key ${own}`, text);
        b.type = 'button';
        b.addEventListener('mousedown', press);
        return b;
      };
      // 放到键区的第几行、第几列(从 1 数)
      const at = <E extends HTMLElement>(e: E, row: number, column: number): E => {
        e.style.gridArea = `${row} / ${column}`;
        return e;
      };

      const root = make('div', 't9');
      const board = make('div', 't9-board card');
      const style = make('style', '', CSS);

      // 数字页开着时中间九个键是 1–9，直接插入
      let digits = false;
      // 分词键仅在输入过程中有效，非输入状态下不发送
      const pressMain = (code: KeyCode): void => { if (code !== 'Quote' || kb.state.composition) typeKey(code); };
      // 中间九个键：键、键上的字、右上角的数字
      const main = MAIN.map(([label, digit, code], i) => {
        const button = at(key('t9-letter', () => (digits ? insert(digit) : pressMain(code))), Math.floor(i / 3) + 1, i % 3 + 2);
        const text = make('span', '', label);
        const corner = make('span', 't9-digit', digit);
        button.append(text, corner);
        return { button, text, corner, label, digit };
      });
      const drawMain = (): void => {
        for (const k of main) {
          k.text.textContent = digits ? k.digit : k.label;
          k.corner.hidden = digits;
        }
        page.textContent = digits ? '返回' : '123';
        page.className = `key t9-key t9-page${digits ? ' on' : ''}`;
        page.ariaPressed = String(digits);
      };

      // 左边一列能滚动，其中的键在 click 时响应：拖动结束时的 click 由页面宿主拦截，拖动不会触发按键
      const tap = (own: string, press: () => void, text: string): HTMLButtonElement => {
        const b = make('button', `key t9-key ${own}`, text);
        b.type = 'button';
        b.addEventListener('click', press);
        return b;
      };
      const side = make('div', 't9-side');
      const list = make('div', 't9-list');
      const marks = PUNCT.map(mark => tap('t9-mark', () => insert(mark), mark));
      list.append(...marks);
      // 右侧的细条：这一列滚动到的位置；内容不超过一屏、尚未取得高度时隐藏
      const bar = make('div', 't9-bar');
      const drawBar = (): void => {
        const { scrollTop, scrollHeight, clientHeight } = list;
        bar.hidden = scrollHeight <= clientHeight;
        if (bar.hidden) return;
        bar.style.top = `${scrollTop / scrollHeight * 100}%`;
        bar.style.height = `${clientHeight / scrollHeight * 100}%`;
      };
      list.addEventListener('scroll', drawBar);
      side.append(list, bar);

      const back = at(key('t9-back', () => hold(repeat => typeKey('Backspace', repeat))), 1, 5);
      back.innerHTML = BACK_ICON;
      // 重输：清除输入串(方案将输入中的 Delete 视为取消)；非输入状态下不发送
      const reset = at(key('t9-reset', () => { if (kb.state.composition) typeKey('Delete'); }, '重输'), 2, 5);
      const zero = at(key('t9-zero', () => insert('0'), '0'), 3, 5);

      // 语言键和全键盘的一个行为(按键渲染服务)：两种语言时换成另一种，多于两种时从它上方弹出语言面板
      const lang: HTMLButtonElement = key('t9-lang', () => ctx.keys.langKey(lang));
      const page = key('t9-page', () => {
        digits = !digits;
        drawMain();
      });
      // 空格：按住说话可用时按住满时限开始语音输入、松开结束，不满即松开是一个空格；期间保持按下的样子，正上方是语音浮窗
      const voiceHold = spaceHold(kb, () => typeKey('Space'), on => { space.className = `key t9-key t9-space${on ? ' held' : ''}`; });
      const space: HTMLButtonElement = key('t9-space', () => { if (!voiceHold.down()) typeKey('Space'); });
      const unmountFloat = ctx.keys.voiceFloat(space);
      const up = (): void => {
        release();
        voiceHold.up();
      };
      const mode = key('t9-mode', () => {
        const { modes } = kb.pack;
        const next = modes[(modes.findIndex(m => m.id === kb.mode.id) + 1) % modes.length];
        if (next && next.id !== kb.mode.id) act({ kind: 'lang', lang: kb.pack.id, mode: next.id });
      });
      const enter = key('t9-enter', () => typeKey('Enter'));
      enter.innerHTML = ENTER_ICON;
      const bottom = make('div', 't9-bottom');
      bottom.append(lang, page, space, mode, enter);

      board.append(side, ...main.map(k => k.button), back, reset, zero, bottom);
      root.append(style, board);
      el.append(root);
      drawMain();
      board.addEventListener('mouseleave', release);
      document.addEventListener('mouseup', up);

      // 期望宽度：插槽高度 × 宽高比，高度变化时重新上报；左边一列的细条随高度重画
      const sizer = new ResizeObserver(() => {
        if (root.clientHeight > 0) ctx.slot.prefer({ width: Math.ceil(root.clientHeight * BOARD_WIDTH / 100) });
        drawBar();
      });
      sizer.observe(root);

      // 一串用 / 隔开的字，当前的那个加深
      const pair = (items: readonly (readonly [text: string, current: boolean])[]): HTMLSpanElement => {
        const box = make('span', 't9-pair');
        items.forEach(([text, current], i) => {
          if (i) box.append('/');
          box.append(make('b', current ? 'cur' : '', text));
        });
        return box;
      };
      // 语言键、模式键的文字随已启用的语言、当前语言和模式变化；仅有一种时禁用。语言多于两种时仅显示当前语言的简称，后接向上的小三角
      const stop = watchEffect(() => {
        const { packs } = kb.state;
        const current = kb.pack;
        const shown = packs.length === 2 ? packs : [current];
        lang.replaceChildren(pair(shown.map(p => [p.short, p.id === current.id] as const)), ...(packs.length > 2 ? [make('small', '', '▴')] : []));
        lang.disabled = packs.length < 2;
        mode.replaceChildren(pair(current.modes.map(m => [ctx.i18n.text(m.key), m.id === kb.mode.id] as const)));
        mode.disabled = current.modes.length < 2;
        back.ariaLabel = ctx.i18n.text(KEY_NAMES.backspace);
        space.ariaLabel = ctx.i18n.text(KEY_NAMES.space);
        enter.ariaLabel = ctx.i18n.text(ENTER_NAME);
        lang.ariaLabel = ctx.i18n.text(KEY_NAMES.lang);
        mode.ariaLabel = ctx.i18n.text(KEY_NAMES.mode);
      });

      // 回到这一列的最前
      const toTop = (): void => {
        list.scrollTop = 0;
        drawBar();
      };
      // 选用第 index 个读法；下一个音节的读法可能与这一批完全相同，这一列不重建，在此回到最前
      const spell = (index: number): void => {
        toTop();
        act({ kind: 'spell', index });
      };
      // 左边一列的内容：输入法给出可选读法时是这些读法(输入串正在使用的加亮，点一下选用)，否则是标点。
      // 列出的读法变化、读法和标点互换时回到最前；其余的状态变化保持滚动到的位置
      let listed = '';   // 这一列列出的读法，空串为标点
      const stopSide = watchEffect(() => {
        const { spellings, spelling } = kb.state;
        const next = spellings.join(' ');
        if (next !== listed) {
          listed = next;
          list.replaceChildren(...(spellings.length ? spellings.map((text, index) => tap('t9-spell', () => spell(index), text)) : marks));
          toTop();
        }
        if (spellings.length) [...list.children].forEach((b, index) => { b.className = `key t9-key t9-spell${index === spelling ? ' on' : ''}`; });
        drawBar();
      });

      return () => {
        stop();
        stopSide();
        sizer.disconnect();
        ctx.slot.prefer(null);
        release();
        voiceHold.cancel();
        unmountFloat();
        document.removeEventListener('mouseup', up);
        root.remove();
      };
    }));
  },
};
