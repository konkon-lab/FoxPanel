// 键盘的约定(预装的输入法组件 yanuo.ime 提供)：远程服务 keyboard 发布的状态和设置、能调的方法、语言包、操作，
// 和它的页面部分提供的 kb 服务；还有输入法组件定的、由别的组件实现的三个远程服务：output(发送目标)、dictation(语音输入)、translation(翻译)。
// 宿主只转发，不看内容。

import type { Text } from '../src/shared/manifest.ts';
import type { Locale } from '../src/shared/types.ts';

// 键盘上文字的语言，跟主窗口的界面语言
export type UiLang = Locale;

// 键盘上的名字：写法和缺语言时的回退同 Text
export type Labels = Text;

export interface PackMode {
  id: string;
  label: Labels;
  key?: string;                        // 模式键上的字，默认取名字的第一个字
  schema?: string;                     // 这个模式用的 rime 方案，默认用语言的
  switches?: Record<string, boolean>;  // 选方案后设的 rime 开关
  direct?: boolean;                    // 不经过输入法，直接打字母
  output?: 'composition' | 'katakana'; // 不出候选，上屏输入串(katakana = 换成片假名)
  lang?: string;                       // 这个模式的文字语言(选字体)，默认用语言的
}

// 清单 ime 字段的内容
export interface ImeDef {
  short: string;              // 语言键上的字
  lang: string;               // 文字语言(BCP 47)，选字体用
  engine: 'rime' | 'hangul';  // hangul = 内置韩文拼字
  schema: string;             // rime 方案；hangul 为空
  modes: PackMode[];          // 至少一个
  enter: 'raw' | 'rime';      // 输入中按回车：上屏字母 / 交给 rime
  latin: boolean;             // 拼音文字：大写字母也进输入串，空格、数字、符号先上屏再原样插入
  keycaps?: Record<string, readonly [string, string?]>;   // 字母键上印的字 [平时, Shift]
}

// 一种输入语言：id 是语言组件的 id
export interface ImePack extends ImeDef {
  id: string;
  name: Labels;
  // 这种语言用的键盘布局：布局组件的 id。语言组件在清单的 requires 里写布局名，提供这个名字的在用的布局组件里组件顺序最前的那个；
  // 一种语言都没有时(直接打字母)是空串
  layout: string;
}

export interface KeyboardSettings {
  showTyping: boolean;          // 打字时让 VRChat 显示输入中
  autoSend: boolean;            // 停笔后自动发到聊天框
  pinMessage: boolean;          // 定时重发输入框文字，使其在 VRChat 中保持显示
  lang: string;                 // 当前语言(语言组件 id)
  modes: Record<string, string>;   // 各语言当前的模式(键是语言组件 id)
}

export interface CandidateItem {
  index: number;
  text: string;
}

// 远程服务 keyboard 的状态
export interface KeyboardState {
  ready: boolean;              // 输入法已部署好
  lang: string;                // 当前语言包
  uiLang: UiLang;
  packs: ImePack[];            // 开着的语言包，按面板顺序
  pack: ImePack;               // 当前语言包
  mode: PackMode;              // 当前语言包的模式
  text: string;
  caret: number;               // 光标位置(UTF-16)
  selStart: number;            // 选区 [selStart, selEnd)，无选区时两者相等
  selEnd: number;
  composition: string;         // 输入串(拼音、假名、韩文)，空 = 不在输入中
  compositionCaret: number;    // 输入串里的光标位置(UTF-16)
  candidates: CandidateItem[];
  dictating: boolean;          // 语音输入中
  dictation: string;           // 语音输入中还没说完的一句
  canDictate: boolean;         // 语音输入接上了(远程服务 dictation 有提供方)
  outputs: { id: string; name: Labels; on: boolean }[];   // 装着的发送目标(清单 provides 里有 output 的组件)，按顺序
  settings: KeyboardSettings;
}

// 键位：与浏览器 KeyboardEvent.code 同名
export type KeyCode =
  | `Key${'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N' | 'O' | 'P' | 'Q' | 'R' | 'S' | 'T' | 'U' | 'V' | 'W' | 'X' | 'Y' | 'Z'}`
  | `Digit${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | 'Backquote' | 'Minus' | 'Equal' | 'BracketLeft' | 'BracketRight' | 'Backslash' | 'Semicolon' | 'Quote' | 'Comma' | 'Period' | 'Slash'
  | 'Space' | 'Backspace' | 'Delete' | 'Tab' | 'Enter' | 'Home' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

// 键盘面板里的部件和别的组件发给输入法组件的操作
export type KeyboardAction =
  | { kind: 'key'; code: KeyCode; shift: boolean; repeat?: boolean }   // shift：字母已按大写锁定换算；repeat：按住连发的(页面里的 kb.act 自己给退格、方向键标上)
  | { kind: 'text'; text: string }                    // 小键盘、特殊符号：直接插入
  | { kind: 'select'; index: number }                 // 选候选
  | { kind: 'caret'; position: number }
  | { kind: 'range'; start: number; end: number }     // 选中一段文字
  | { kind: 'paste' }
  | { kind: 'copy' }
  | { kind: 'clear' }
  | { kind: 'send' }
  | { kind: 'dictate' }                               // 开 / 关语音输入
  | { kind: 'clearOutputs' }                         // 清除各发送目标上显示的内容(聊天气泡)
  | { kind: 'output'; id: string; on: boolean }      // 开关一个发送目标的组件
  | { kind: 'lang'; lang: string; mode?: string }    // 切换语言，可同时指定模式
  | { kind: 'settings'; patch: Partial<KeyboardSettings> };

// 远程服务 keyboard 能调的方法
export interface KeyboardCalls {
  act(a: KeyboardAction): void;                   // 按键等操作
  insert(text: string): void;                     // 在光标处插入
  dictated(text: string, final: boolean): void;   // 识别结果：final = false 只显示，true 插入；只收生效的 dictation 提供方发的
  dictationEnded(): void;                         // 语音输入在别处停了；只收生效的 dictation 提供方发的
}

// 输入框空着时在框里无事可做的键：退格和四个方向键
export type IdleKey = 'Backspace' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

// 输入法组件往总线频道 yanuo.ime/idle-key 发的通知：输入框空着(没有文字、没有在拼的输入串、没有语音输入中的字)时按了这些键，
// 别的组件据此在自己那边删字、移动。repeat = 按住连发的；从有字按住删到空的那一次不发，松开再按才发
export interface IdleKeyNotice {
  key: IdleKey;
  repeat: boolean;
}

// 页面里的输入状态和操作(输入法组件的页面部分提供，要 inject；清单里写 requires: ["keyboard"])
export interface KbService {
  readonly state: Readonly<KeyboardState>;   // 响应式(Vue reactive)，用 Vue 的组件可以直接在 computed 里读；也可以监听 kb/change
  readonly pack: ImePack;                    // 当前语言
  readonly mode: PackMode;                   // 当前语言的模式
  act(a: KeyboardAction): void;
  page(dir: -1 | 1): void;                   // 候选翻页：发出 kb/page，由候选栏处理
  setOutput(id: string, on: boolean): void;  // 开关一个发送目标的组件(「发送到」)
}

// 输入法组件的页面部分在页面的上下文里发的事件
export interface KbEvents {
  'kb/change'(state: Readonly<KeyboardState>): void;   // 输入状态变了
  'kb/page'(dir: -1 | 1): void;                        // 候选翻页
}

// ---------- 输入法组件定的接口：由别的组件实现，输入法组件来用 ----------
// 实现的组件清单写 provides: ["output"] 等，主进程代码里用 ctx.relay.serve 登记并发布状态(发布了才算接上)。
// output 可以同时有几个，输入法组件用 ctx.relay.every 都用上；dictation、translation 同名的提供者里组件顺序最前的那个生效。
// 三个接口都只收主进程组件发的调用(调用者的 where 是 process)：面板页面、媒体页面发的，实现要丢掉，translate 按失败回

// 发送的一句
export interface OutputPayload {
  text: string;      // 原文
  spoken: string;    // 译文(没翻译时等于原文)
  notify: boolean;   // 提示音(VRChat 聊天框)
}

// 远程服务 output 的状态：这个发送目标能做什么。输入法组件只认值是 true 的项；没发布、发布的不是对象的不算接上，什么都不发给它
export interface OutputState {
  live: boolean;     // 也收自动送出和 PIN 的实时内容
  typing: boolean;   // 能显示「正在输入」
  clear: boolean;    // 能清除显示的内容
}

// 远程服务 output 能调的方法
export interface OutputCalls {
  send(p: OutputPayload): void;   // 发送
  typing(on: boolean): void;      // 显示 / 收起「正在输入」；状态里 typing 为 true 的才会被调
  clear(): void;                  // 清除显示的内容；状态里 clear 为 true 的才会被调
}

// 远程服务 dictation 的状态：没有内容，发布了就表示语音输入接上了
export type DictationState = Record<string, never>;

// 远程服务 dictation 能调的方法。识别结果用远程服务 keyboard 的 dictated / insert 交回去，不是按钮停下的用 dictationEnded 告诉。
// 输入法组件关了、停了时发不出 stop：实现要订阅远程服务 keyboard，它的状态变成 null 时自己停下
export interface DictationCalls {
  start(): void;   // 语音输入按钮按下
  stop(): void;    // 再按一次
}

// 远程服务 translation 的状态：没有内容，发布了就表示翻译接上了
export type TranslationState = Record<string, never>;

// 远程服务 translation 能调的方法
export interface TranslationCalls {
  translate(text: string): string;   // 返回译文；出错时调用失败，返回的不是文字也按失败算(输入法组件用原文)
}
