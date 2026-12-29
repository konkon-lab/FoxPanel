// 键盘的约定(预装的输入法组件提供)：远程服务 keyboard 发布的状态和设置、能调的方法、语言包、操作，
// 和它的页面部分提供的 kb 服务；还有输入法组件定的、由别的组件实现的四个远程服务：output(发送目标)、dictation(语音输入)、translation(翻译)、
// keyboard-engine(外接输入引擎)。
// 宿主只转发，不看内容。

import type { Locale, Text } from '../src/shared/public/base.ts';

// 键盘上文字的语言，与主窗口的界面语言一致
export type UiLang = Locale;

// 键盘上的名字：写法和缺语言时的回退同 Text
export type Labels = Text;

// 一种语言的一个模式。语言组件的清单里 key、lang 可以不写，输入法组件读取时补全
export interface PackMode {
  id: string;
  label: Labels;
  key: Labels;                         // 模式键上的字；清单里写的是一个字符串，没写时是名字(每种语言的)的第一个字
  lang: string;                        // 这个模式的文字语言(BCP 47)，选字体用；清单里没写时是语言的
  schema?: string;                     // 这个模式用的 rime 方案，默认用语言的
  switches?: Record<string, boolean>;  // 选方案后设的 rime 开关
  direct?: boolean;                    // 不经过输入法，直接打字母
  output?: 'composition' | 'katakana'; // 不出候选，上屏输入串(katakana = 换成片假名)
  predict?: 'hans' | 'hant';           // 上屏后给出联想词，查哪份联想表：hans 简体中文，hant 繁体中文；不写 = 这个模式没有联想
}

// 一种语言在键盘上的样子
export interface PackFace {
  short: string;              // 语言键上的字
  lang: string;               // 文字语言(BCP 47)；输入中的文字用当前模式的 lang
  modes: PackMode[];          // 至少一个
  keycaps?: Record<string, readonly [string, string?]>;   // 字母键上印的字 [平时, Shift]
}

// 语言组件清单里 contributes.keyboard 的内容
export interface ImeDef extends PackFace {
  engine: 'rime' | 'hangul';  // hangul = 内置韩文拼字
  schema: string;             // rime 方案；hangul 为空
  enter: 'raw' | 'rime';      // 输入中按回车：上屏字母 / 交给 rime
  latin: boolean;             // 拼音文字：大写字母也进输入串，空格、数字、符号先上屏再原样插入
}

// 外接输入引擎(远程服务 keyboard-engine)的一种语言：输入串和候选都由引擎给
export interface ExternalDef extends PackFace {
  engine: 'external';
}

// 一种输入语言
export type ImePack = (ImeDef | ExternalDef) & {
  id: string;                 // 语言组件的 id；外接输入引擎的语言是「提供方的组件 id:引擎里的语言 id」
  name: Labels;
  // 这种语言用的键盘布局：布局组件的 id。清单的 requires 里写布局名(语言组件、外接输入引擎的提供方都一样)，
  // 值是这个名字生效的提供者(同名的布局启用了几个时是选用的那个)；一种语言都没有时(直接打字母)是空串
  layout: string;
  layoutName: string;         // 这种语言用的是哪一类键盘：清单 requires 里写的、由 layout 这个布局组件提供的布局名；一种语言都没有时是空串
};

export interface KeyboardSettings {
  showTyping: boolean;          // 打字时让 VRChat 显示输入中
  autoSend: boolean;            // 停笔后自动发到聊天框
  pinMessage: boolean;          // 定时重发输入框文字，使其在 VRChat 中保持显示
  predict: boolean;             // 上屏后给出联想词(当前模式写了 predict 时)
  holdToDictate: boolean;       // 按住空格说话：按住空格开始语音输入，松开结束
  lang: string;                // 选中的语言(ImePack 的 id)；空串 = 没选过，用第一个开着的；当前语言读 KeyboardState.lang
  modes: Record<string, string>;   // 各语言当前的模式(键是 ImePack 的 id)
}

// 一个候选：index 是选它时交回去的标识
export interface CandidateItem {
  index: number;
  text: string;
}

// 续取到的一段候选
export interface CandidateSlice {
  items: CandidateItem[];
  next: number | null;   // 再往后续取时传的位置；null = 取完了
}

// 当前语言和模式的输入引擎：deploying = rime 正在部署词库，完成后可用；ready = 能用；failed = rime 无法使用，切换到不用 rime 的语言或模式后仍可输入。
// 直接打字母的模式、韩文、外接输入引擎的语言始终为 ready
export type KeyboardStatus = 'deploying' | 'ready' | 'failed';

// 一次语音输入：从开始到这一次的识别结果到齐
export interface DictationRun {
  hold: boolean;      // 由按住按键开始(松开结束)；否则由语音输入按钮开始
  said: string;       // 这一次已说完、已插入输入框的文字
  waiting: boolean;   // 已停止收音，正在等待这一次余下的识别结果
}

// 远程服务 keyboard 的状态
export interface KeyboardState {
  status: KeyboardStatus;      // 当前语言和模式的输入引擎能否使用
  lang: string;                // 当前语言包
  uiLang: UiLang;
  packs: ImePack[];            // 开着的语言包，按面板顺序
  pack: ImePack;               // 当前语言包
  mode: PackMode;              // 当前语言包的模式
  text: string;
  caret: number;               // 光标位置(UTF-16)
  selStart: number;            // 选区 [selStart, selEnd)，无选区时两者相等
  selEnd: number;
  composition: string;         // 输入串(拼音、假名、韩文)；没有输入串、也没有候选 = 不在输入中
  compositionCaret: number;    // 输入串里的光标位置(UTF-16)
  compositionFixed: number;    // 输入串开头到读法已固定的音节为止的长度(UTF-16)；没有已固定的音节时为 0
  candidates: CandidateItem[];
  candidatesNext: number | null;   // 候选没给全时，往后续取(candidateSlice)传的位置；null = 给全了
  // 输入串里第一个读法未固定的音节可选的读法(一种按键对应几种读法的语言：九宫格拼音的按键 6、4 可以是 ni、mi)；当前语言不给出时为空
  spellings: string[];
  spelling: number | null;     // 输入串正在使用的是 spellings 里的第几个；均不是时为 null
  predictions: string[];       // 联想词：输入框光标前的文字之后常接的词；只在刚上屏、不在输入中时有，下一次操作时清除
  dictating: boolean;         // 语音输入中
  dictation: string;           // 语音输入中还没说完的一句
  // 这一次语音输入；没有时为 null。语音输入停止后，提供方的状态写明会告知结果到齐(waits)时保留到 dictationSettled，否则随即为 null
  dictationRun: DictationRun | null;
  idleKey: IdleKeyNotice | null;   // 输入框为空时最近一次按下的退格键或方向键；一次都没按过是 null
  canDictate: boolean;        // 语音输入可用(远程服务 dictation 有提供方)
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
  | { kind: 'key'; code: KeyCode; shift: boolean; repeat?: boolean }   // shift：字母已按大写锁定换算；repeat：按住连发的，由画键的组件在连发的那几次标上，第一次按下不标
  | { kind: 'text'; text: string }                    // 小键盘、特殊符号：直接插入
  | { kind: 'select'; index: number }                 // 选候选
  | { kind: 'spell'; index: number }                  // 选用 spellings 里的第 index 个读法：该音节固定为此读法，候选只保留读音相符的
  | { kind: 'predict'; text: string }                 // 选联想词：text 不在状态的 predictions 里时不处理
  | { kind: 'caret'; position: number }
  | { kind: 'range'; start: number; end: number }     // 选中一段文字
  | { kind: 'paste' }
  | { kind: 'copy' }
  | { kind: 'clear' }
  | { kind: 'hidden' }                                // 键盘面板收起了(页面里的 kb 服务自己发)
  | { kind: 'send' }
  | { kind: 'dictate' }                               // 开 / 关语音输入
  | { kind: 'dictateHold'; on: boolean }              // 按住说话：on = true 按下，不在语音输入时开始；false 松开，结束由按住开始的那一次
  | { kind: 'clearOutputs' }                         // 清除各发送目标上显示的内容(聊天气泡)
  | { kind: 'output'; id: string; on: boolean }      // 开关一个发送目标的组件
  | { kind: 'lang'; lang: string; mode?: string }    // 切换语言，可同时指定模式
  | { kind: 'settings'; patch: Partial<KeyboardSettings> };

// 远程服务 keyboard 能调的方法
export interface KeyboardCalls {
  // 从 after 这个位置往后续取候选，最多 limit 个(不写是 200，上限 200)；候选已经换了一批时是空的一段
  candidateSlice(after: number, limit?: number): CandidateSlice;
  act(a: KeyboardAction): void;                   // 按键等操作
  insert(text: string): void;                     // 输入中的内容上屏后，在光标处插入
  // 语音输入的识别结果，只收生效的 dictation 提供方发的。final = false：没说完的一句，仅在语音输入中接受，只显示在光标处(空文字清除显示着的半句)；
  // true：说完的一句，清除显示着的半句后按 insert 原样插入(只有空白的不插入)，停止语音输入之后到达的同样插入
  dictated(text: string, final: boolean): void;
  dictationEnded(): void;                         // 语音输入在别处停了；只收生效的 dictation 提供方发的
  // 停止的那一次语音输入的识别结果已到齐(含失败、取消)；只收生效的 dictation 提供方发的。状态里 waits 为 true 的提供方每次停止后都要调
  dictationSettled(): void;
}

// 输入框空着时在框里无事可做的键：退格和四个方向键
export type IdleKey = 'Backspace' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

// 键盘状态里的一栏(KeyboardState.idleKey)：输入框为空(无文字、无在拼的输入串、无语音输入中的字)时最近一次按下的此类键，
// 其他组件据此执行删除、移动。seq 每按一次加 1(从 1 起)：使用方记录已处理的最后一个序号，序号变化时才处理，
// 首次读取到的状态仅记录序号、不处理。repeat = 按住连发的；从有字按住删到空的那一次不计入，松开后再次按下才计入
export interface IdleKeyNotice {
  seq: number;
  key: IdleKey;
  repeat: boolean;
}

// 页面里的输入状态和操作(输入法组件的页面部分提供，要 inject；清单里写 requires: { "keyboard": {} })
export interface KbService {
  readonly state: Readonly<KeyboardState>;   // 响应式(Vue reactive)，用 Vue 的组件可以直接在 computed 里读；也可以监听 kb/change
  readonly pack: ImePack;                    // 当前语言
  readonly mode: PackMode;                   // 当前语言的模式
  // 语音输入的音量和自动结束的倒计时(生效的 dictation 提供方状态里的两项，收窄后的)；响应式，没有提供方或不合约定时两项均为 null
  readonly voice: Readonly<Pick<DictationState, 'level' | 'ending'>>;
  act(a: KeyboardAction): void;
  candidateSlice(after: number, limit?: number): Promise<CandidateSlice>;   // 续取候选，见 KeyboardCalls
  page(dir: -1 | 1): void;                   // 候选翻页：发出 kb/page，由候选栏处理
  setOutput(id: string, on: boolean): void;  // 开关一个发送目标的组件(「发送到」)
}

// 输入法组件的页面部分在页面的上下文里发的事件
export interface KbEvents {
  'kb/change'(state: Readonly<KeyboardState>): void;   // 输入状态变了
  'kb/page'(dir: -1 | 1): void;                        // 候选翻页
}

// ---------- 输入法组件定的接口：由别的组件实现，输入法组件来用 ----------
// 实现的组件清单写 provides: { "output": {} } 等，主进程代码里用 ctx.relay.serve 登记并发布状态(发布后视为可用)。
// output 可以同时有几个，登记均生效，输入法组件通过 ctx.relay.every 使用全部提供方；dictation、translation、keyboard-engine 只用生效的提供者：
// 启用的提供者恰为一个时是它，不止一个时是选用的那个，没有选用时均不生效。
// 四个接口仅接受主进程组件的调用(调用者的 where 是 process)：面板页面、媒体页面、画布页面发的，实现应忽略，等待结果的调用返回失败

// 发送的一句
export interface OutputPayload {
  text: string;      // 原文
  spoken: string;    // 译文(没翻译时等于原文)
  notify: boolean;   // 提示音(VRChat 聊天框)
}

// 远程服务 output 的状态：这个发送目标能做什么。输入法组件只认值是 true 的项；未发布或发布的不是对象时视为不可用，不向其发送任何内容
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

// 没有声音持续了一段时间、即将自动结束语音输入
export interface DictationEnding {
  left: number;   // 距自动结束还有多少毫秒
  span: number;   // 从开始提示到自动结束共多少毫秒
}

// 远程服务 dictation 的状态：发布即表示语音输入可用。键盘面板里的部件经页面的 kb.voice 读 level 和 ending
export interface DictationState {
  waits: boolean;                    // true = 每次停止后，这一次的识别结果到齐时调远程服务 keyboard 的 dictationSettled
  level: number | null;              // 收音期间麦克风此刻的音量，0–1；不在收音或取不到音量时为 null
  ending: DictationEnding | null;    // 没有声音、即将自动结束时的倒计时；其余时候为 null
}

// 远程服务 dictation 能调的方法。识别结果通过远程服务 keyboard 的 dictated 返回；非按钮触发的停止通过 dictationEnded 通知。
// 输入法组件关了、停了时发不出 stop：实现要订阅远程服务 keyboard，它的状态变成 null 时自己停下
export interface DictationCalls {
  start(hold: boolean): void;   // 开始语音输入；hold = 由按住按键开始、松开时结束，期间不应自动结束
  stop(): void;                 // 结束语音输入：语音输入按钮再按一次，或松开按住的键
}

// 远程服务 translation 的状态：没有内容，发布即表示翻译可用
export type TranslationState = Record<string, never>;

// 远程服务 translation 能调的方法
export interface TranslationCalls {
  translate(text: string): string;   // 返回译文；出错时调用失败，返回的不是文字也按失败算(输入法组件用原文)
}

// 外接输入引擎提供的一种语言，列在键盘的语言面板上
export interface KeyboardEngineInput {
  id: string;      // 引擎里的语言 id：小写字母、数字、- 和 _，1–32 个字符
  name: string;    // 语言面板上的名字
  short: string;   // 语言键上的字
  lang: string;    // 文字语言(BCP 47)，选字体用
}

// 引擎处理完一次操作后的输入状态
export interface KeyboardEngineResult {
  revision: number;            // 只增的序号：调用的结果和状态里的 update 共用，输入法组件只用比上一份新的；提供方每次登记可以从 1 数起
  handled: boolean;            // key：引擎处理了这个键；没处理的可打字的键由输入法组件原样插入
  composition: string;         // 输入串
  compositionCaret: number;    // 输入串里的光标位置(UTF-16)
  candidates: CandidateItem[]; // 候选的开头一段；index 由引擎定，一次组字里不重复
  next: number | null;         // 候选没给全时，往后续取(candidateSlice)传的位置；null = 给全了
  commit: string;              // 这次上屏的文字，没有是空串
}

// 引擎自己发生的变化(不是哪次调用的结果)：input = 它属于哪种语言
export interface KeyboardEngineUpdate extends KeyboardEngineResult {
  input: string;
}

// 远程服务 keyboard-engine 的状态
export interface KeyboardEngineState {
  inputs: KeyboardEngineInput[];         // 这个引擎提供的语言，按语言面板上的顺序
  update: KeyboardEngineUpdate | null;   // 最近一次自己发生的变化；还没有时是 null。输入法组件首次读取该提供方时已存在的更新不予处理
}

// 远程服务 keyboard-engine 能调的方法。input = 键盘当前语言在引擎里的 id；出错时调用失败
export interface KeyboardEngineCalls {
  // 一个键，不带 Shift(Shift 打出的字符输入法组件自己插入)。输入法组件结束输入(发送、Tab、插入文字之前)时发 Space，直到没有未完成的输入：
  // 结果里仍有候选时继续发，handled 为假或调用失败时停下，最多 8 次。引擎的空格要把第一个候选上屏(可每次一段)；
  // 空格用于转换、更换候选的引擎会被发满 8 次。停下时仍有未完成的输入，显示的输入串由输入法组件插入输入框，随后调 cancel
  key(input: string, code: KeyCode): KeyboardEngineResult;
  select(input: string, index: number): KeyboardEngineResult;    // 选候选；index 不在当前这批候选中时不选择，返回当前的输入状态
  // 从 after 这个位置往后续取候选，最多 limit 个；候选已更新时返回空结果，新的候选经状态中的 update 提供
  candidateSlice(input: string, after: number, limit: number): CandidateSlice;
  cancel(input: string): KeyboardEngineResult;                   // 丢弃未完成的输入(含结束输入时空格未能上屏的部分)
  reset(): KeyboardEngineResult;                                 // 键盘不用这个引擎了(换了语言、面板收起)：结束会话，释放占用的资源
}

declare module '../src/shared/public/services.ts' {
  interface RemoteMap {
    keyboard: { state: KeyboardState; calls: KeyboardCalls };
    'keyboard-engine': { state: KeyboardEngineState; calls: KeyboardEngineCalls };
    output: { state: OutputState; calls: OutputCalls };
    dictation: { state: DictationState; calls: DictationCalls };
    translation: { state: TranslationState; calls: TranslationCalls };
  }
}

declare module '../src/shared/public/page.ts' {
  interface PageServices {
    kb: KbService;   // 要 inject
  }
}

declare module 'cordis' {
  interface Events extends KbEvents {}
}
