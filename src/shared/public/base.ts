// 组件看得到的类型的基础部分：界面语言、文案、运行日志、远程调用的发起方、状态栏的项。
// 本文件夹只放组件看得到的类型和定义取值的 as const 数组，文件之间只相互导入。

// 界面语言
export const LOCALES = ['zh-Hans', 'zh-Hant', 'ja', 'en', 'ko'] as const;
export type Locale = typeof LOCALES[number];
export type LanguageSetting = 'system' | Locale;

// 文案：一个字符串，或按界面语言分的多份
export type Text = string | Partial<Record<Locale, string>>;

// 文案表：每种界面语言的键相同
export type Messages<K extends string = string> = Record<Locale, Record<K, string>>;

// 运行日志的一行：source 为空 = 宿主，否则是组件 id
export type LogLevel = 'info' | 'warn' | 'error';
export interface LogEntry {
  id: number;
  time: number;
  level: LogLevel;
  source: string;
  text: string;
}

// 远程服务的一次调用是谁发的，核心填，不由调用方自报。
// where：process = 主进程组件(component 是它的 id)，panel = 面板页面(component 是面板 id)，
// canvas = 画布页面(component 是开它的组件 id)，media = 媒体页面(一页里的组件分不开，component 为空串)
export interface Caller {
  component: string;
  where: 'process' | 'panel' | 'canvas' | 'media';
}

// 状态栏项的灯：绿 / 黄 / 灰
export const STATUS_LEDS = ['ok', 'wait', 'idle'] as const;

// 状态栏里组件上报的一项：灯、名字、名字后面的数；有 state 或 rows 时悬停弹出卡片
export interface StatusItem {
  led: typeof STATUS_LEDS[number];
  label: Text;
  value?: Text;
  state?: Text;                            // 卡片标题行右边的状态文字
  rows?: { label: Text; value: Text }[];   // 卡片里的行
}
