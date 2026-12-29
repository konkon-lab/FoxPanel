// FoxPanel 组件 SDK：宿主挂在 Cordis 上下文(ctx)上的服务的类型。本文件只有再导出：
// 宿主给的类型定义在 src/shared/public/，组件之间的约定各占本文件夹里的一个文件，由它把自己的服务并入对应的服务表。
// 组件入口默认导出一个 Cordis 插件；面板页面里的组件(根组件、部件、服务组件的页面部分)的 apply 拿到 PageContext，主进程组件拿到 MainContext，
// 主窗口里的组件拿到 WindowContext，画布页面(主进程组件用 ctx.canvas 开的自己的离屏页面)里的那个入口拿到 CanvasContext。
// 全局服务(overlay、i18n，以及组件提供的服务如 kb、keys、osc)要在插件的 inject 里声明；其余挂在 ctx 上的直接可用。
// 服务组件用 ctx.provide(名字, 对象) 提供服务，名字写进清单的 provides；用它的组件在清单写 requires、在插件写 inject。
// 跨进程、跨页面用的服务走远程服务(ctx.relay)：提供方是主进程组件，名字同样写进清单的 provides；
// 组件要用，清单的 requires 里要有这个名字(没有提供者也能工作的写 { "optional": true })。

// ---------- 宿主 ----------

export type { Caller, LanguageSetting, Locale, LogEntry, LogLevel, Messages, StatusItem, Text } from '../src/shared/public/base.ts';
export type { ComponentForm, ComponentShape, Manifest, Need, Offer, PanelAnchor, PanelDecl, PanelPiece, PanelScale, PanelSpawn, PieceAnchor, SettingDef } from '../src/shared/public/manifest.ts';
export type {
  ComponentGroup, ComponentPatch, ComponentResult, ComponentRow, GroupItem, InstallResult, MarketBlock, MarketContent, MarketItem, MarketPack, MarketPackage, MarketSettings, MarketSummary, MarketVersion, MismatchReason, NpmOp,
  PackInfo, ServiceMismatch, UnusableInstalled, UnusablePackage, UnusableReason,
} from '../src/shared/public/components.ts';
export type { CloseAction, ThemeMode } from '../src/shared/public/fox.ts';
// 组件数据、总线、组件的状态、远程服务
export type {
  BusService, PageRelayService, Provided, ReadStateService, RelayService, Remote, RemoteEvery, RemoteMap, RemoteOptions, Served, Serving, StorageService,
} from '../src/shared/public/services.ts';
// 面板页面、媒体页面、画布页面里的组件
export type {
  CanvasContext, I18nService, OverlayOptions, OverlayService, PageContext, PageServices, PanelPageService, PanelPart, PartSize, SlotService,
} from '../src/shared/public/page.ts';
// 主进程组件
export type {
  AppInfo, AppService, CanvasFeed, CanvasHostService, CanvasOptions, Diagnostic, DiagnosticsService, LogsService, MainContext, MainServices, PanelFeed, PanelFrame, PanelInfo, PanelInput,
  PanelMode, PanelPageState, PanelsHostService, StateService, StatusService, VirtualMic, VirtualMicService, VirtualMicState,
} from '../src/shared/public/main.ts';
// VR 运行时
export type {
  XrActionSet, XrActionValue, XrBox, XrController, XrDevice, XrEvent, XrEye, XrEyeImage, XrFrame, XrHand, XrHandle, XrHit, XrLayer, XrLayerState, XrMat, XrOptions, XrPlace,
  XrPose, XrRoom, XrService, XrSession, XrSource, XrSpace, XrVec3,
} from '../src/shared/public/xr.ts';
// 主窗口里的组件
export type {
  WindowContext, WindowEntry, WindowI18nService, WindowPage, WindowService, WindowServices, WindowSettingRow, WindowSettings, WindowSlot, WindowTable,
  WindowTableEntry,
} from '../src/shared/public/window.ts';

// ---------- 平台的能力约定，任何功能均可使用 ----------

// 合成服务 synthesizer
export type { SynthesizedAudio, SynthesizerCalls, SynthesizerState } from './speech.ts';
// 翻译服务 translator
export type { TranslatorCalls, TranslatorState } from './translation.ts';
// 识别服务 recognizer
export type { RecognizerCalls, RecognizerState } from './dictation.ts';

// ---------- 组件之间的约定 ----------

// 键盘：预装的输入法组件提供的远程服务 keyboard、页面中的 kb 服务，及其定义的 output、dictation、translation、keyboard-engine 四个远程服务
export type {
  CandidateItem, CandidateSlice, DictationCalls, DictationEnding, DictationRun, DictationState, ExternalDef, IdleKey, IdleKeyNotice, ImeDef, ImePack, KbEvents, KbService, KeyboardAction, KeyboardCalls,
  KeyboardEngineCalls, KeyboardEngineInput, KeyboardEngineResult, KeyboardEngineState, KeyboardEngineUpdate, KeyboardSettings, KeyboardState, KeyboardStatus,
  KeyCode, Labels, OutputCalls, OutputPayload, OutputState, PackFace, PackMode, TranslationCalls, TranslationState, UiLang,
} from './keyboard.ts';
// 按键渲染：页面中的 keys 服务
export type { KeysService } from './keys.ts';
// 显示方：远程服务 panels
export type { ControllerKind, DisplayOptions, PanelPatch, PanelsCalls, PanelsState, PanelView } from './panels.ts';
// 手柄输入：显示方交给手柄输入面板的事件，面板用 ctx.panel.onSignal 接收
export type { PadInput, PadKey } from './pad.ts';
// OSC：主进程组件的 osc 服务
export type { OscArg, OscNumber, OscSendArg, OscService } from './osc.ts';
// 用量：主进程组件和主窗口的 usage 服务
export type { UsageBook, UsageDecl, UsageEntry, UsageService, UsageTotal, WindowUsageService } from './usage.ts';
// 主窗口的 components、settings、dashboard、market 服务
export type { ComponentTreeGroup, PendingInstall, WindowComponentsService } from './window-components.ts';
export type { SettingsSection, WindowSettingsService } from './window-settings.ts';
export type { DashboardCard, WindowDashboardService } from './window-dashboard.ts';
export type { WindowMarketService } from './window-market.ts';
