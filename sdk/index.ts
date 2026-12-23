// FoxPanel 组件 SDK：宿主挂在 Cordis 上下文(ctx)上的服务的类型。
// 组件入口默认导出一个 Cordis 插件；面板页面里的组件(根组件、部件、服务组件的页面部分)的 apply 拿到 PageContext，主进程组件拿到 MainContext，
// 画布页面(主进程组件用 ctx.canvas 开的自己的离屏页面)里的那个入口拿到 CanvasContext。
// 全局服务(overlay、i18n，以及组件提供的服务如 kb、keys、osc)要在插件的 inject 里声明；其余挂在 ctx 上的直接可用。
// 服务组件用 ctx.provide(名字, 对象) 提供服务，名字写进清单的 provides；用它的组件在清单写 requires、在插件写 inject。
// 跨进程、跨页面用的服务走远程服务(ctx.relay)：提供方是主进程组件，名字同样写进清单的 provides；
// 页面里的组件要用，清单的 requires 里要有这个名字(没有提供者也能工作的写 { "optional": true })。
// 键盘的约定(预装的输入法组件提供的远程服务 keyboard、页面中的 kb 服务，及其定义的 output、dictation、translation、keyboard-engine 四个远程服务)位于 keyboard.ts；
// 平台的三份能力约定(任何功能均可使用)：合成服务 synthesizer 位于 speech.ts，翻译服务 translator 位于 translation.ts，识别服务 recognizer 位于 dictation.ts，均由本文件一并导出。
// 手柄输入的约定(显示方交给手柄输入面板的事件)位于 pad.ts。

import type { Context } from 'cordis';
import type { ShallowRef } from 'vue';
import type { RecognizerCalls, RecognizerState } from './dictation.ts';
import type {
  DictationCalls, DictationState, KbEvents, KbService, KeyboardCalls, KeyboardEngineCalls, KeyboardEngineState, KeyboardState, OutputCalls, OutputState, TranslationCalls, TranslationState,
} from './keyboard.ts';
import type { SynthesizerCalls, SynthesizerState } from './speech.ts';
import type { TranslatorCalls, TranslatorState } from './translation.ts';
import type { XrService } from './xr.ts';
import type { Caller, Locale, LogEntry, LogLevel, StatusItem, Text } from '../src/shared/public/base.ts';
import type { Manifest, PanelAnchor, PanelScale, SettingDef } from '../src/shared/public/manifest.ts';
import type { ComponentRow } from '../src/shared/public/components.ts';
import type { PanelInfo, VirtualMicState } from '../src/shared/types.ts';
import type { AppInfo, Diagnostic, PanelInput, PanelMode, PanelPageState } from '../src/shared/host-protocol.ts';
export type { Diagnostic } from '../src/shared/host-protocol.ts';

export type {
  CandidateItem, CandidateSlice, DictationCalls, DictationState, ExternalDef, IdleKey, IdleKeyNotice, ImeDef, ImePack, KbEvents, KbService, KeyboardAction, KeyboardCalls,
  KeyboardEngineCalls, KeyboardEngineInput, KeyboardEngineResult, KeyboardEngineState, KeyboardEngineUpdate, KeyboardSettings, KeyboardState, KeyCode, Labels,
  OutputCalls, OutputPayload, OutputState, PackFace, PackMode, TranslationCalls, TranslationState, UiLang,
} from './keyboard.ts';
export type { SynthesizedAudio, SynthesizerCalls, SynthesizerState } from './speech.ts';
export type { TranslatorCalls, TranslatorState } from './translation.ts';
export type { RecognizerCalls, RecognizerState } from './dictation.ts';
export type {
  XrActionSet, XrActionValue, XrBox, XrController, XrDevice, XrEvent, XrEye, XrEyeImage, XrFrame, XrHand, XrHandle, XrHit, XrLayer, XrLayerState, XrMat, XrOptions, XrPlace,
  XrPose, XrRoom, XrService, XrSession, XrSource, XrSpace, XrVec3,
} from './xr.ts';
export type { Caller, LanguageSetting, Locale, LogEntry, LogLevel, Messages, StatusItem, Text } from '../src/shared/public/base.ts';
export type { PadInput, PadKey } from './pad.ts';
export type { AppInfo, PanelInput, PanelMode, PanelPageState } from '../src/shared/host-protocol.ts';
export type { CloseAction, PanelInfo, ThemeMode, VirtualMic, VirtualMicState } from '../src/shared/types.ts';
export type {
  ComponentGroup, ComponentPatch, ComponentResult, ComponentRow, GroupItem, MarketItem, MarketPack, MarketPackage, MarketSettings, MarketSummary, NpmOp, PackInfo,
} from '../src/shared/public/components.ts';
export type { ComponentForm, ComponentShape, Manifest, Need, PanelAnchor, PanelDecl, PanelPiece, PanelScale, PanelSpawn, PieceAnchor, SettingDef } from '../src/shared/public/manifest.ts';

// ---------- 两边都有 ----------

// 组件自己的数据(JSON 值)，页面和主进程两侧是同一份；卸载组件时删除
export interface StorageService {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

// 页面和主进程组件之间的消息；频道名用「组件id/名字」。面板页面和媒体页面里只能发、只能收这一页加载的组件的频道，
// 一条消息存成 JSON 不超过 256 KB。core/ 开头的频道是核心发的通知(页面也能收)：core/component-removed = 一个组件卸载完了，数据是它的 id
export interface BusService {
  send(channel: string, data?: unknown): void;
  on(channel: string, fn: (data: unknown) => void): () => void;   // 返回取消函数；组件卸载时自动取消
}

// 本组件的状态(主窗口、面板页面里读)：主进程部分用 ctx.state.set 发布的最新一份，响应式；
// 没发布过、主进程部分不在(没加载、卸载了、进程退出了)时为 null。值是 unknown，自己收窄。媒体页面、画布页面里没有
export interface ReadStateService {
  readonly value: ShallowRef<unknown>;
}

// ---------- 远程服务 ----------

// 约定好的远程服务：名字 → 状态和能调的方法。别的组件用声明合并往里加自己的：
// declare module '@konkon-lab/foxpanel-sdk' { interface RemoteMap { 名字: { state: …; calls: … } } }
export interface RemoteMap {
  keyboard: { state: KeyboardState; calls: KeyboardCalls };
  'keyboard-engine': { state: KeyboardEngineState; calls: KeyboardEngineCalls };
  panels: { state: PanelsState; calls: PanelsCalls };
  output: { state: OutputState; calls: OutputCalls };
  dictation: { state: DictationState; calls: DictationCalls };
  translation: { state: TranslationState; calls: TranslationCalls };
  synthesizer: { state: SynthesizerState; calls: SynthesizerCalls };
  translator: { state: TranslatorState; calls: TranslatorCalls };
  recognizer: { state: RecognizerState; calls: RecognizerCalls };
}

// 一个方法的参数和结果(结果是 promise 时取它给出的值)
type CallArgs<F> = F extends (...args: infer A) => unknown ? A : never;
type CallResult<F> = F extends (...args: never[]) => infer R ? Awaited<R> : never;

// 用一个远程服务：读它的状态、调它的方法。S 是状态，M 是方法表。
// 方法名由字母、数字、下划线、$ 组成，不以数字开头，最长 64 个字符；参数是普通数据(普通对象、数组、基本类型、BigInt、二进制缓冲和它的视图)，
// 存成 JSON 不超过 64 KB(二进制按字节数算)。不合格的调用宿主不转给提供方。结果按结构化克隆原样交回，宿主不看内容、不限大小
export interface Remote<S, M> {
  readonly state: Readonly<S> | null;             // 没有提供者、或它还没发布过时为 null；页面里是响应式的(Vue)
  readonly provider: string | null;               // 生效的提供方的组件 id，没有生效的提供方时为 null；页面里是响应式的(Vue)
  // 生效的提供方发布了状态、或生效的提供方换了时回调(登记时不调)：每次发布各回调一次，按发布的先后，内容和上一份一样的也回调。
  // 返回取消函数，组件卸载时自动取消
  watch(fn: (state: Readonly<S> | null) => void): () => void;
  // 等结果：方法名或参数不合格、没有提供者、方法不存在、提供方出错或已停止、生效的提供方变更、超时(默认 15 秒，见 RemoteOptions)未返回时失败
  call<K extends keyof M>(method: K, ...args: CallArgs<M[K]>): Promise<CallResult<M[K]>>;
  // 不等结果：交给宿主就返回，同一个组件进程或页面发的按先后送到提供方；无法送达(没有提供者、方法名或参数不合格)时忽略
  tell<K extends keyof M>(method: K, ...args: CallArgs<M[K]>): void;
}

// 远程服务的一个提供方：组件 id 和它发布的状态(还没发布过时为 null)
export interface Provided<S> {
  readonly component: string;
  readonly state: Readonly<S> | null;
}

// 用一个远程服务的全部提供方(同一个名字由几个组件各自实现、同时都在用的服务；清单 requires 里给它写 { "every": true })：
// 读名单和各自的状态，指定组件调它的方法。方法名和参数的要求同 Remote；component 不在名单里时等结果的调用失败、不等结果的调用予以忽略。
// 等结果的调用在该提供方撤销或重新登记、其组件停用或停止、超时未返回时失败；生效的提供方换了不影响它
export interface RemoteEvery<S, M> {
  readonly list: readonly Provided<S>[];          // 登记了的提供方，按组件顺序；宿主通知之前为空
  // 名单变了、或哪个提供方发布了状态时回调(登记时不调)：每次发布各回调一次，按发布的先后，内容和上一份一样的也回调；
  // 其他提供方发布时，同一份状态会随名单再次回调。返回取消函数，组件卸载时自动取消
  watch(fn: (list: readonly Provided<S>[]) => void): () => void;
  call<K extends keyof M>(component: string, method: K, ...args: CallArgs<M[K]>): Promise<CallResult<M[K]>>;
  tell<K extends keyof M>(component: string, method: K, ...args: CallArgs<M[K]>): void;
}

// 提供方的实现：一个普通对象，方法是它自己的属性；第一个参数是宿主填的调用者，其余参数以 unknown 接收，由实现自行收窄
export type Served<M> = { [K in keyof M]: (caller: Caller, ...args: unknown[]) => unknown };

// 提供方手里的把手
export interface Serving<S> {
  // 这个登记生效着。只用一个的服务：本组件是这个名字选用的提供者；没有选用记录时，同名的提供者(在用、清单 provides 里有这个名字的组件)
  // 只有它一个。这样的登记发布的状态 use 的订阅方看得到，调用都交给它。
  // 全部提供者都用的服务(有装着的组件在清单 requires 里给它写了 { "every": true })：登记均生效。
  // 待命时(选用的不是它)、宿主尚未通知时、撤销之后为 false
  readonly active: boolean;
  watch(fn: (active: boolean) => void): () => void;   // 是否生效发生变化时回调(登记时不调用)；返回取消函数，撤销登记或组件卸载时自动取消
  // 这个登记被用着：登记生效，并且有在用的组件在清单 requires 里写了这个名字(按清单算，不看实际订阅)。
  // 宿主尚未通知时、撤销之后为 false
  readonly used: boolean;
  // used 变了时回调(登记时不调用，订阅后自己读一次 used)；返回取消函数，撤销登记或组件卸载时自动取消
  watchUsed(fn: (used: boolean) => void): () => void;
  // 发布状态(整份)：生效时发给 use 的订阅方，待命期间发布的状态，在生效后由订阅方接收最近一份；用 every 的组件在名单里随时看得到。
  // 发到订阅方的每次发布，订阅方的 watch 各回调一次，按发布的先后；宿主不合并、不比较内容
  publish(state: S): void;
  close(): void;                                  // 撤销登记；组件卸载时自动撤销
}

// 取一个远程服务的把手时的选项
export interface RemoteOptions {
  // 这个把手发的等结果的调用(call)等多久(毫秒)：宿主夹在 15 秒到 60 秒之间，不写时 15 秒
  waitMs?: number;
}

export interface RelayService {
  // 使用生效的提供方，用于只用一个的服务；全部提供者都用的服务取到的状态和 provider 一直是 null，调用失败。
  // options 仅在主进程组件中起作用，页面中的组件传入也会被忽略(页面发的调用都等 15 秒)。
  // 同一个组件对同一个名字再取一次时，后一次给的 waitMs 对这个名字起作用，没给时沿用之前给的
  use<N extends keyof RemoteMap>(name: N, options?: RemoteOptions): Remote<RemoteMap[N]['state'], RemoteMap[N]['calls']>;
  // 只有主进程组件能调(页面里调会抛出异常)：这个名字的全部提供方，名字在清单 requires 里写 { "every": true }。options 同 use，和 use 的把手各记各的
  every<N extends keyof RemoteMap>(name: N, options?: RemoteOptions): RemoteEvery<RemoteMap[N]['state'], RemoteMap[N]['calls']>;
  // 只有主进程组件能调，清单的 provides 里要有 name。全部提供者都用的服务，登记均生效。
  // 只用一个的服务，同名的提供者有几个在用时，所选用的提供者生效，其余处于待命状态：
  // 用户选用了别的才换；所选用的提供者停用或未登记(加载出错、尚未加载完成)时，其他提供者不替代生效，没有选用记录而在用的不止一个时都不生效。
  // 是否生效通过返回的把手查询(active、watch)
  serve<N extends keyof RemoteMap>(name: N, impl: Served<RemoteMap[N]['calls']>): Serving<RemoteMap[N]['state']>;
}

// ---------- 显示方的约定(远程服务 panels) ----------

// 显示方：把面板页面显示出来并处理交互的主进程组件。每块面板是否打开、位置、附着对象、宽度、是否锁定均由显示方管理，存在它自己的组件数据里。
// 选项、同时显示的上限、两个快捷位指向哪块面板是显示方自己的设置(在组件页改)，状态里照设置给出。
// 面板进目录时(显示方第一次见到它，或者它的组件关掉后又打开)算打开；如需隐藏某块面板，请停用其组件

// 一块面板在显示方那里的状态
export interface PanelView {
  id: string;                      // 面板 id(等于组件 id)
  name: Text;
  icon?: string;                   // 图标地址(svg)
  // 打开着；被总开关收起着的也算。面板用自己的收起按钮(ctx.panel.hide)收起后是 false，通过总开关显示面板时(toggleAll)一并恢复
  open: boolean;
  // 这一刻在显示：打开着、没被总开关收起、显示方连着、没超过同时显示的上限；附着在头显或手上的还要那个设备在，
  // 抬手才显示的还要正面朝向眼睛
  visible: boolean;
  pinned: boolean;                 // 常显：总开关不收起它
  locked: boolean;                 // 锁定：不能抓、不能缩放，点击照常
  // 附着在哪：world = 留在空间里，head = 跟着头显，left / right = 跟着左手 / 右手的手柄。面板第一次出现时取清单的值，
  // 清单写附着在手上的一开始锁着
  anchor: PanelAnchor;
  glance: boolean;                 // 抬手才显示：附着在手上时只在正面朝向眼睛时显示；附着在别处时不起作用
  meters: number;                  // 宽度(米)，在 minMeters 和 maxMeters 之间：页面是清单里的宽度时的，页面改了自己的宽度的，显示出来的等比变
  minMeters: number;               // 能缩放到的宽度范围(米)，清单里声明的
  maxMeters: number;
  quick: 0 | 1 | 2;                // 显示方的设置里指向它的快捷位，0 = 没有
  error?: string;                  // 出错停用的原因；出错的面板算关着(open 为 false)，再打开、总开关显示面板、显示方重新连上时重试
}

// 显示方的选项
export interface DisplayOptions {
  blockInput: boolean;             // 指着或抓着面板时挡住游戏按键
  grabDelay: 0 | 0.15 | 0.4;       // 抓取延迟(秒)：握把按住这么久面板才跟手；附着在手上的面板固定 0.4 秒
  stretch: boolean;                // 双手缩放
  snap: boolean;                   // 松手时吸正
  // 面板由不显示变成显示时(总开关恢复、快捷位键、打开、重连后重建都算)的摆放：不动 / 只拉回不在面前的 / 每次重排；
  // 仅作用于留在空间中的面板，附着在头显或手上的不受影响
  recenter: 'never' | 'away' | 'always';
}

export interface PanelsState {
  headset?: string;                // 显示方连接的头显型号
  display: Text;                   // 显示方的名字
  connected: boolean;              // 显示方连上了；没连上时面板都不在显示，布局照常能改
  stowed: boolean;                 // 有面板被总开关收起着：toggleAll 会恢复它们
  locked: boolean;                 // 全局锁：所有面板都不能抓、不能缩放
  limit: number;                   // 同时显示的上限(块)；打开着的面板多过它时快捷位指向的面板优先占用名额，其余的只显示目录里靠前的
  options: DisplayOptions;
  panels: PanelView[];             // 面板目录里的每一块，按组件顺序
  controller: ControllerKind | null;   // 已连接手柄的种类；未连接、没有手柄或显示方不区分种类时为 null
}

// 手柄的种类：touch = Meta(Oculus) Touch 和按键布局相同的 PICO 手柄，index = Valve Index，vive = HTC Vive，other = 其他
export type ControllerKind = 'touch' | 'index' | 'vive' | 'other';

// 一块面板能改的项
export type PanelPatch = Partial<Pick<PanelView, 'pinned' | 'locked' | 'meters' | 'anchor' | 'glance'>>;

// 参数不对、目录里没有这块面板的调用不做任何事；结果都从状态里看
export interface PanelsCalls {
  // 打开或关掉一块面板，不动别的。有面板被总开关收起着时打开的这一块单独显示；显示着的已到上限时打不开(快捷位指向的面板除外)。
  // 关闭后保留位置和大小；已关闭的面板在总开关显示面板时一并恢复
  open(id: string, on: boolean): void;
  // 总开关：有面板藏着 → 全部显示；否则把打开着的非常显面板整组收起；两样都没有时不做任何事(出错停用的面板重试)。
  // 隐藏状态 = 存在被总开关收起的面板(状态里的 stowed)，或者目录里有关着的面板(用自己的收起按钮、快捷位键、open(id, false) 关掉的；
  // 有没有快捷位指向它都算)。
  // 全部显示 = 恢复被收起的那一组，关着的面板都打开，出错停用的重试；打开着的多过上限时照上限的规则显示：
  // 快捷位指向的面板占着位置，其余的只显示目录里靠前的。
  // 出错停用的面板(没被关掉、只是带着 error 停用着)不算藏着，别的面板显示着时照样整组收起
  toggleAll(): void;
  // 到面前：打开这块面板并按清单的 spawn 重新放到面前；不写 id = 显示着的面板都重新放。附着在头显或手上的面板位置不动
  summon(id?: string): void;
  // 回到清单的默认值：附着在哪、抬手才显示、宽度照清单，位置回到默认(留在空间里的按清单的 spawn 放到面前，附着的回到那个设备的默认位置)，
  // 锁定照清单的附着对象(在手上的锁着，别的不锁)；常显不动
  reset(id: string): void;
  // 改一块面板，只改给了的项。meters 夹在这块面板的 minMeters 和 maxMeters 之间；设为常显的面板被总开关收起着时显示出来。
  // anchor 变了时位置回到新附着对象的默认位置(world 是放到面前)；变成 left / right 时抬手才显示、锁着，宽度超过 0.3 米的缩到 0.3 米
  // (不小于 minMeters)——同一次调用中指定的 glance、locked、meters 按指定值生效
  set(id: string, patch: PanelPatch): void;
  lockAll(on: boolean): void;      // 全局锁
  bindings(): void;                // 在桌面上打开显示方的手柄按键绑定界面；未连接或显示方没有该界面时不执行任何操作
}

// ---------- 页面组件 ----------

// 组件自己的元素：面板的根组件拿到整个页面的根元素，部件拿到所在插槽里属于自己的子元素。
// 插槽是根组件页面里带 data-slot 的元素，名字写在清单的 panel.slots 里；清单 slot 写了这个名字的部件组件
// 由宿主挂进去(panel.slots 里写了 single 的插槽只挂选用的那一个)。带 data-region 的元素是给弹层盖的区域
export interface SlotService {
  readonly el: HTMLElement;
  // 在 el 里渲染，返回卸载函数(调用 render 返回的清理函数并清空 el)；放在 ctx.effect 里，组件卸载时自动调用：
  // ctx.effect(() => ctx.slot.mount(el => { ...; return () => {...} }))
  mount(render: (el: HTMLElement) => (() => void) | void): () => void;
  // 报这个部件想要的大小(CSS 像素，只写要的那一项；null = 不要求)。根组件可在 ctx.panel.parts 中读取，是否采纳及如何排布由根组件决定；
  // 不占插槽的组件(服务的页面部分、根组件)调了不起作用
  prefer(size: PartSize | null): void;
}

// 部件想要的大小(CSS 像素)
export interface PartSize {
  width?: number;
  height?: number;
}

export interface OverlayOptions {
  cover?: string;        // 盖住根组件里 data-region 为这个名字的元素；不写则盖住整个页面
  dismiss?: boolean;     // 点空白处关闭，默认 true
}

// 弹层：在根组件之上；返回关闭函数
export interface OverlayService {
  open(render: (el: HTMLElement, close: () => void) => (() => void) | void, options?: OverlayOptions): () => void;
}

export interface I18nService {
  readonly locale: Locale;   // 界面语言(响应式)
  text(t: Text): string;     // 按界面语言取文案
}

// 按键渲染(预装的按键渲染组件提供，要 inject；清单写 requires: { "keys": {} })
export interface KeysService {
  // 把布局 JSON 画进布局组件 part 的插槽，返回卸载函数；layout = 布局组件的 JSON，由按键渲染校验
  mount(part: PageContext, layout: unknown): () => void;
  // 语言键按下时做的事：开着的语言有两种时换成另一种；多于两种时开或关语言面板(从 key 上方弹出，左边对齐它，列出各种语言)；
  // 只有一种时不做。自己画键的布局组件的语言键也调它，和按布局 JSON 画的键盘一个行为；key = 按下的那个键的元素
  langKey(key: HTMLElement): void;
}

// 面板里的一个部件：挂在根组件插槽里的组件和它的元素
export interface PanelPart {
  readonly id: string;
  readonly slot: string;     // 它挂进的插槽名；宿主给它的元素带类名 fox-part 和 fox-<插槽名>
  readonly name: string;     // 按界面语言取好的名字(响应式)
  readonly icon?: string;    // 图标地址(svg)
  readonly el: HTMLElement;  // 宿主放进插槽元素里的那个元素；根组件可以改它的 hidden(比如只显示选中的侧栏页)
  readonly preferred: PartSize | null;   // 这个部件报的想要的大小(响应式)；没报是 null
}

// 面板页面里组件的 ctx.panel：这一页是哪块面板、外观、显示状态、各插槽里的部件
export interface PanelPageService {
  readonly id: string;                           // 面板 id
  readonly width: number;                        // 页面宽高(CSS 像素，响应式)：清单里的，或 resize 改成的
  readonly height: number;
  // 改这一页的宽高(CSS 像素；不写的那一项用清单里的值，都不写 = 回到清单的宽高)。宿主取整并夹在面板宽高的范围里，
  // 纹理像素超过上限的不改；改成后 width / height 跟着变，显示方把面板的宽度(米)按页面宽度等比缩放。
  // 页面重载后宽高照旧，页面关掉再开时回到清单里的值
  resize(width?: number, height?: number): void;
  readonly dark: boolean;                        // 深色(响应式)
  setDark(on: boolean): void;                    // 全部面板一起变
  // 显示方让这一页画着(响应式)；false 时页面不出帧。留在空间里的面板等于正被显示；附着在头显或手上的面板该显示而
  // 设备不在、没抬手时也是 true(这一刻在不在显示看远程服务 panels 的 PanelView.visible)
  readonly visible: boolean;
  readonly preview: boolean;                     // 显示在普通窗口里
  readonly pieced: boolean;                      // 页面切成几块显示(清单声明了 panel.pieces)，不宜整页遮盖
  parts(slot: string): readonly PanelPart[];     // 这个插槽里的部件，按组件顺序；根组件用它画页签、判断缺件
  // 指定该插槽当前使用的部件(组件 id；null = 不指定)。本页的组件均可指定，以最后一次指定为准；显示哪个由根组件决定
  // (输入法组件的页面部分按当前语言指定键区 layout 使用的布局)
  select(slot: string, id: string | null): void;
  selected(slot: string): string | null;         // 该插槽当前指定的部件(响应式)；未指定时为 null
  // 请求显示方收起该面板(关闭并保留位置和大小)；没有显示方时无效。通过总开关显示面板时一并恢复
  hide(): void;
  // 显示方给这块面板的消息(显示方的 feed.input({ kind: 'signal', data }))：内容由显示方和面板约定，宿主只限大小，
  // 收到的值按外部输入收窄(手柄输入的约定见 pad.ts)。返回取消函数
  onSignal(fn: (data: unknown) => void): () => void;
}

// 媒体页面里的组件(清单写了 media 入口的)只有 id、config、storage、bus、log、relay
export interface PageServices {
  id: string;                // 本组件 id
  panel: PanelPageService;
  keys: KeysService;         // 组件提供，要 inject
  kb: KbService;             // 输入法组件提供(见 keyboard.ts)，要 inject
  slot: SlotService;
  overlay: OverlayService;   // 宿主的全局服务，要 inject
  i18n: I18nService;         // 宿主的全局服务，要 inject
  storage: StorageService;
  bus: BusService;
  config: Record<string, unknown>;   // 设置(已补默认值，不含 secret)
  log(text: string, level?: LogLevel): void;   // 写进运行日志；级别默认 info
  relay: RelayService;       // 只有 use；名字要在本组件清单的 requires 里
  state: ReadStateService;   // 本组件主进程部分发布的状态
}

export type PageContext = Context & PageServices;

// 画布页面里的组件：这一页只跑开它的组件包里的一个入口。slot 的 el 是整页的根元素(透明底，铺满页面)，prefer 不起作用；
// 没有 panel、overlay，也没有别的组件在面板页面里提供的服务；和自己的主进程部分经 ctx.bus 的「组件 id/…」频道往来
export type CanvasContext = Context & Pick<PageServices, 'id' | 'config' | 'storage' | 'bus' | 'log' | 'relay' | 'slot' | 'i18n'>;

// ---------- 主进程组件 ----------

// 应用信息和对应用的操作
export interface AppService {
  readonly info: AppInfo;                       // 最新的一份
  watch(fn: (info: AppInfo) => void): () => void;   // 变了回调(登记时不调)；返回取消函数，组件卸载时自动取消
  // 开关一个装着的组件：仅操作该组件，不一并启用其必需的服务和选用的组件。只能开关提供了本组件清单 requires 里写的服务的组件，其他组件不在此接口的控制范围内
  setOn(id: string, on: boolean): void;
  clipboard: { read(): Promise<string>; write(text: string): void };   // 系统剪贴板的文字；读不了时为空串
}

// 虚拟麦克风(核心提供)：将声音写入系统中的虚拟麦克风，VRChat、Discord 等程序选择它作为麦克风即可录到。
// 声音按片段发送：begin 开始一段，audio 逐块发送采样，end 表示发送完毕，cancel 表示取消。clip 是组件自行指定的编号(安全正整数)。
// 同一组件的各段按 begin 的先后依次播放，不同组件的声音混合在一起。采样为 48 kHz 单声道 16 位 PCM(小端)。
// - 仅 state.mics 中 ready 为真的麦克风可写入声音。begin 返回 true 表示核心已接受该段，不表示有程序录到了它。
// - 麦克风的 capturing 为布尔值时：无程序录制该麦克风时，送来的声音被丢弃，不保留到以后。capturing 为 null 时驱动不提供此项，
//   声音始终写入麦克风。
// - 从静音开始播放时核心约 70 毫秒后将声音写入麦克风：预留的余量使边生成边发送、按实时速度到达的采样也能连续；核心最多领先麦克风 250 毫秒写入，
//   发送更快的采样排队等待。cancel 后核心约 30 毫秒内淡出(淡出 5 毫秒)。驱动自身的缓冲另计，录到的时刻比上述时间更晚。
// - 一段尚未发送完毕、排队的采样已播放完：末尾淡出，后续采样到达时淡入并继续播放；此种停顿超过 30 秒时，该段按发送完毕处理。
// - 一个组件最多同时排队 256 段、2 分钟的采样，超出的 begin 返回 false、超出的采样块被丢弃并记录一行日志(来源为本组件)。
// - 组件卸载、重新加载或进程退出时，其排队中的声音全部丢弃，正在播放的淡出；重新加载的实例与此前实例的编号互不冲突。
export interface VirtualMicService {
  readonly state: Readonly<VirtualMicState> | null;   // 核心告知之前为 null
  watch(fn: (state: Readonly<VirtualMicState>) => void): () => void;   // 状态变化时回调(登记时不调用)；返回取消函数，组件卸载时自动取消
  // 开始一段，写入编号为 mic 的麦克风：已接受为 true；编号已占用(已取消但仍在淡出的也计入)、该麦克风不可用、队列已满时为 false
  begin(clip: number, mic: number): Promise<boolean>;
  audio(clip: number, pcm: Uint8Array): void;           // 该段的下一块采样：字节数为偶数，一块不超过 48000 字节(0.5 秒)
  end(clip: number): void;                              // 该段发送完毕，播放至结束
  cancel(clip: number): void;                           // 取消该段：尚未播放的丢弃，正在播放的淡出；此后送来的采样丢弃，不记录日志
}

// 一项的累计：各用量、次数、费用；cost 为 null = 有用量但不知道价格
export interface UsageTotal {
  amount: Record<string, number>;
  calls: number;
  cost: number | null;
}

// 清单 contributes.usage：记用量的组件的币种和各用量的单位名
export interface UsageDecl {
  currency: string;                 // 币种代码，三个大写字母
  units: Record<string, Text>;      // 用量名(字母开头，字母、数字和 _) → 单位名；calls 是用量组件自动记的次数
}

// 组件记的一笔
export interface UsageEntry {
  item: string;                     // 项，一般是模型名
  amount: Record<string, number>;   // 用量名(UsageDecl.units 里的键) → 数量
  cost?: number;                    // 这一笔的费用，不知道价格时不写
}

// 用量账本：日期(YYYY-MM-DD) → 组件 id → 项(item) → 累计
export type UsageBook = Record<string, Record<string, Record<string, UsageTotal>>>;

// 用量(预装的用量组件提供)：记一笔，按天、按项汇总，主窗口在组件详情里显示；用量单位和币种写在清单的 contributes.usage 里(UsageDecl)。
// 用量组件没开时没有这个服务，记用量的组件在清单写 requires: { "usage": { "optional": true } }，用 ctx.get('usage')?.add(...)
export interface UsageService {
  add(entry: UsageEntry): void;
}

// OSC(预装的 OSC 组件提供)：订阅 VRChat 发来的地址、发往 VRChat
export type OscArg = number | boolean | string;
// 发送时写明类型的数字：float 编成 float32，int 编成 int32；不写明的数字整数编成 int32、其余编成 float32
export interface OscNumber { type: 'float' | 'int'; value: number }
export type OscSendArg = OscArg | OscNumber;
export interface OscService {
  on(address: string, fn: (...args: OscArg[]) => void): () => void;   // 返回取消函数
  send(address: string, args: OscSendArg[]): void;
}

// 状态栏里本组件的一项：null = 去掉；组件停用时自动去掉
export interface StatusService {
  set(item: StatusItem | null): void;
}

// 本组件的状态：发布整份(能存成 JSON 的值，不超过 256 KB，超过的丢弃并记一行警告)，宿主记着最新的一份，
// 交给本组件在主窗口和面板页面里的部分(ctx.state.value)，不给别的组件。和总线消息按发出的先后送达，宿主不合并、不节流。
// 组件卸载完、进程退出时宿主清空(读的一方得到 null)
export interface StateService {
  set(value: unknown): void;
}

// 运行日志：接收每一行(首先推送内存中已有的行)，返回取消函数
export interface LogsService {
  on(fn: (line: LogEntry) => void): () => void;
}

// 每个组件一个订阅，确认后交付下一条。进程重启时续读未确认的记录。
export interface DiagnosticsService {
  readonly run: string;
  on(fn: (event: Diagnostic, ack: () => void) => void): () => void;
  reset(): void;   // 停止订阅并丢弃本组件的进度
}

// 面板页面的一帧：GPU 共享纹理的 NT 句柄(已复制进本进程)
export interface PanelFrame {
  seq: number;
  handle: bigint;                               // 用完调 release(seq) 并自己关掉句柄
  width: number;                                // 这一帧纹理的像素
  height: number;
}

// 组件开着的一页(显示方开的面板页面，或组件自己的画布页面)
export interface PanelFeed {
  readonly id: string;                          // 面板 id；画布页面的是「组件 id/入口路径」
  readonly width: number;                       // 纹理像素(窗口方式下是页面像素)；宿主通知之前为 0
  readonly height: number;
  readonly state: PanelPageState;
  onFrame(fn: (f: PanelFrame) => void): void;   // 接收帧；未登记回调时，宿主发来的帧由组件进程关闭句柄并归还
  onDrop(fn: (seq: number) => void): void;      // 宿主已丢弃该帧(积压的帧过多)：不可再使用，应关闭句柄，无需 release
  onSize(fn: (width: number, height: number) => void): void;
  onState(fn: (state: PanelPageState, detail?: string) => void): void;
  release(seq: number): void;                   // 这一帧用完了
  input(e: PanelInput): void;                   // 指点事件
  setPainting(on: boolean): void;               // 停画 / 恢复(恢复时宿主让页面重画一帧)；窗口方式下是隐藏 / 显示窗口
  setFrameRate(fps: number): void;              // 不超过这一页的帧率上限(面板清单里的，或开画布页面时给的)
  close(): void;                                // 关掉页面
}

// 画布页面的宽高(CSS 像素，64–4096 的整数)、纹理倍数、帧率上限(1–60 的整数)；纹理像素(宽 × 高 × scale²)不超过 4 194 304
export interface CanvasOptions {
  width: number;
  height: number;
  scale: PanelScale;
  fps: number;
}

// 组件自己开着的一张画布页面：成员同 PanelFeed，另能改页面的宽高
export interface CanvasFeed extends PanelFeed {
  // 改页面的宽高(CSS 像素，要求同 CanvasOptions)：宽高和现在的不一样时纹理像素跟着变，onSize 得到新的；
  // 和现在的一样时什么都不做，onSize 不触发；不合格的不改，运行日志里有一行警告
  resize(width: number, height: number): void;
}

// 画布页面(ctx.canvas)：主进程组件开一张自己的离屏页面，页面里跑本组件包里 entry 这个入口(包内的相对路径，各段用「/」分开、
// 不写「.」段；ES 模块，默认导出 Cordis 插件，apply 拿到 CanvasContext)，画出的帧只交给本组件。入口不写在清单里。
// 同一个入口只有一页，再次打开时复用原页面(宽高、帧率照这一次给的；纹理倍数不同时页面重建)；一个组件最多同时有 2 页。
// options 不合格、包里没有这个入口、页面数到了上限时页面状态是 failed(detail 是原因)。
// 页面的设置变了时页面重新加载；组件停用时自动放开，页面由宿主留一段时间
export interface CanvasHostService {
  open(entry: string, options: CanvasOptions): CanvasFeed;
}

// 面板目录和面板页面(ctx.panels)
export interface PanelsHostService {
  readonly list: readonly PanelInfo[];          // 面板目录：开着的组件声明的面板，按组件顺序
  watch(fn: (list: readonly PanelInfo[]) => void): () => void;   // 目录变了回调(登记时不调)；返回取消函数，组件卸载时自动取消
  // 开一块面板的页面：只有当前生效的显示方(清单 provides 里有 panels 的组件里选用的那个)能开，别的组件开了页面状态是 failed；
  // 显示方从 ctx.relay.serve('panels', …) 返回的把手上查询自身是否生效(active、watch)，待命期间不打开页面。
  // frames = 离屏渲染并交帧，window = 普通窗口；同一块面板全程序只有一页。组件停用时自动放开，页面由宿主留一段时间
  open(id: string, mode?: PanelMode): PanelFeed;
}

export interface MainServices {
  panels: PanelsHostService;
  canvas: CanvasHostService;
  xr: XrService;                                // VR 运行时，见 xr.ts
  relay: RelayService;
  app: AppService;
  virtualMic: VirtualMicService;
  usage: UsageService;                          // 组件提供，见上
  status: StatusService;
  state: StateService;                          // 本组件的状态，主窗口、面板页面里的部分读
  logs: LogsService;
  diagnostics: DiagnosticsService;
  osc: OscService;                              // 组件提供，要 inject
  storage: StorageService;
  bus: BusService;
  id: string;                                   // 本组件 id
  config: Record<string, unknown>;              // 本组件的设置，含解密后的 secret
  // 清单 requires 里必需的服务交出的设置：服务名 → 提供它的组件在设置项上写了 expose 的那些项(secret 是解密后的，没填是空串)；
  // 提供者一项都没写的服务名不在里面，可选的服务不给
  exposed: { readonly [service: string]: Readonly<Record<string, unknown>> | undefined };
  dataDir: string;                              // 数据文件夹(绝对路径)
  appDir: string;                               // 程序目录(随程序带的 vendor 等)
  log(text: string, level?: LogLevel): void;    // 写进运行日志；级别默认 info
}

export type MainContext = Context & MainServices;

// ---------- 主窗口页面组件(kind: window) ----------

// 一个主窗口页面：侧栏入口 + 铺满内容区的 Vue 组件
export interface WindowPage {
  id: string;                 // 页面 id，别的页面用它跳转
  title: Text;                // 侧栏上的名字
  icon: unknown;              // @lucide/vue 的图标组件
  component: unknown;         // Vue 组件
  order?: number;             // 侧栏位置，小的在上；相同时按组件顺序
}

// 插槽：往宿主的固定位置放一块 Vue 组件
// app：放在整个窗口上的内容(对话框之类)；layout：铺满窗口的外壳(顶栏、侧栏、内容区、状态栏)，有几个时用组件顺序最前的
export interface WindowSlot {
  type: 'app' | 'layout';
  component: unknown;         // Vue 组件
  order?: number;
}

// 设置页的一节：同 id 的合成一节，节里按组件顺序放各组件的自定义内容和配置项
export interface WindowSettings {
  id: string;                 // 节 id
  title: Text;                // 节标题(同 id 取第一个)
  order?: number;             // 节的顺序，小的在上
  keys?: string[];            // 本组件配置里放进这一节的键，不写 = 全部
  component?: unknown;        // 放在配置项前面的 Vue 组件
}

// 登记表：一个主窗口组件用 @konkon-lab/foxpanel-window 的 createTable 建，经自己提供的服务交出；别的组件用 ctx.window.add 往里放内容
export interface WindowTable {
  readonly entries: readonly WindowTableEntry[];   // 响应式；按 order、再按组件顺序排
}
export interface WindowTableEntry {
  readonly owner: string;       // 登记它的组件 id
  readonly component: unknown;  // Vue 组件
  readonly order: number;       // 没写为 0
  readonly area: string;        // 没写为空
}
export interface WindowEntry {
  component: unknown;         // Vue 组件；同一个组件往同一张表里再次登记它时替换原来的
  order?: number;             // 小的在前；相同时按组件顺序
  area?: string;              // 放在哪里，含义由建表的组件定
}

// 登记都返回撤销函数；组件停用时自动全部去掉，重新加载时到加载完成才整批替换。
// settings 在 ctx.inject 回调里登记时用 sub.effect(() => sub.window.settings(...))，服务失效时随之撤销；
// add 在 ctx.inject 回调里直接调用，提供登记表的组件重新加载时内容不中断
export interface WindowService {
  page(page: WindowPage): () => void;   // 注册页面
  slot(slot: WindowSlot): () => void;   // 注册插槽内容
  settings(s: WindowSettings): () => void;   // 登记到设置页
  add(table: WindowTable, entry: WindowEntry): () => void;   // 往别的组件给出的登记表里放一项
}

// 主窗口文案：加一种语言的一组键；界面用 @konkon-lab/foxpanel-window 的 t 取
export interface WindowI18nService {
  define(locale: Locale, messages: Record<string, string>): void;
}

// 组件管理(预装的组件页提供，要 inject)：组件树、显示名、安装流程和最近的错误，都是响应式的
export interface ComponentTreeGroup {
  key: string;
  title: string;
  parent: string | null;   // 上级分组的 key；顶层的分组为 null
  rows: ComponentRow[];    // 直接在这个分组里的组件，不含里面的分组的
}
export interface PendingInstall {
  manifest: Manifest;
  code: boolean;              // 带代码
  replaces: string | null;    // 要替换的已装版本
}
export interface WindowComponentsService {
  readonly tree: readonly ComponentTreeGroup[];   // 组件页各级的全部分组，按树里从上到下的顺序(上级排在前面)
  nameOf(row: ComponentRow): string;              // 显示名(重命名过的优先)
  openComponent(id: string): void;                // 打开组件页并显示这个组件的详情
  openGroup(key: string): void;                   // 打开组件页并显示这个分组(key 取自 tree)
  // 组件详情里由别的组件放的各节：用 ctx.window.add 登记，Vue 组件拿到 props { id }(正在看的组件)；
  // order 小于 0 的在设置各节前面，其余在后面
  readonly sections: WindowTable;
  error: string;                                 // 最近一次操作的错误，空 = 没有
  readonly installMenu: readonly { key: string; label: string }[];   // 「安装组件」菜单
  install(key: string): void;                     // 选了菜单里的一项
  readonly pending: PendingInstall | null;        // 等确认的安装
  confirm(ok: boolean): Promise<void>;            // 确认或取消
}

// 仪表盘(预装的仪表盘组件提供，要 inject)：别的组件用 ctx.window.add 往 cards 里放卡片，area 是放在哪一列(left / right，没写为 left)，
// 同列按 order 从小到大；卡片要撑满剩余高度时自己设 flex: 1
export interface WindowDashboardService {
  readonly cards: WindowTable;
}

// 清单 contributes.dashboard：仪表盘上的快捷设置卡，列出组件自己的几个设置项；组件停用时也显示
export interface DashboardCard {
  title: Text;
  keys: string[];              // 卡片上列出的设置项(清单 config 里的键)
  area?: 'left' | 'right';     // 放在哪一列，没写为 left
  order?: number;              // 同列从小到大，和登记表 cards 里的卡片一起排，没写为 0
  toggle?: Text;               // 标题旁放组件的开关，这是开关的说明
  link?: boolean;              // 标题旁放「前往设置」
  grow?: boolean;              // 撑满所在列的剩余高度
}

// 市场(预装的市场组件提供，要 inject)
export interface WindowMarketService {
  open(): void;   // 打开市场页
}

// 设置页(预装的设置页组件提供，要 inject)：节和配置项在不在设置页改
export interface SettingsSection {
  id: string;
  title: Text;
  order: number;
}
export interface WindowSettingsService {
  readonly sections: { readonly general: SettingsSection; readonly look: SettingsSection; readonly about: SettingsSection };
  edits(owner: string, def: SettingDef): boolean;   // 这个配置项登记到了设置页并在那里改
}

// 主窗口里的用量账本(预装的用量组件提供，要 inject)：响应式
export interface WindowUsageService {
  readonly book: UsageBook;
}

export interface WindowServices {
  id: string;                        // 本组件 id
  window: WindowService;
  i18n: WindowI18nService;
  storage: StorageService;
  bus: BusService;
  state: ReadStateService;           // 本组件主进程部分发布的状态
  usage: WindowUsageService;         // 组件提供，要 inject
  components: WindowComponentsService;   // 组件管理提供，要 inject
  settings: WindowSettingsService;   // 设置组件提供，要 inject
  dashboard: WindowDashboardService;     // 仪表盘提供，要 inject
  market: WindowMarketService;       // 市场提供，要 inject
  config: Record<string, unknown>;   // 设置(已补默认值，不含 secret)
  log(text: string, level?: LogLevel): void;   // 写进运行日志；级别默认 info
}

export type WindowContext = Context & WindowServices;

declare module 'cordis' {
  interface Events extends KbEvents {}
}
