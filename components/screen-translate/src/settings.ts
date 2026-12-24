// 设置的收窄：将清单 config 的各项规整为 Settings。无效值采用清单默认值，数值限定在清单规定的范围内。
// 清单的 provider(翻译服务)不在 Settings 中：其值为 translator 的选用记录，由 main.ts 交给 chosenTranslator。

import type { Locale, XrEye } from '@konkon-lab/foxpanel-sdk';
import { rgbOf, type Rgb } from './color.ts';
import { GRIP_MIN, HOLD_MS } from './gesture.ts';
import { packOf, threadsOf, type Pack } from './ocr-models.ts';
import { customThresholds, MERGES, PRESETS, SHAPE, type Merge, type Thresholds } from './paragraphs.ts';

export const AUTO = 'auto';   // 设置 target 的值：目标语言用界面语言
// 能选的目标语言(语言标签)
export const TARGETS: readonly string[] = ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'yue', 'fr', 'de', 'es', 'ru'];

// 译文放在哪：world 留在截图时的位置，head 跟着头显、固定在视野正中
export type Pin = 'world' | 'head';
export const PINS: readonly Pin[] = ['world', 'head'];

// 译文的对齐：auto 表示由译文页依据原文确定
export type Align = 'auto' | 'left' | 'center' | 'right';
export const ALIGNS: readonly Align[] = ['auto', 'left', 'center', 'right'];

// 设置 textColor、backColor 的值：auto 颜色取自截图，custom 使用设置中指定的颜色
export type ColorMode = 'auto' | 'custom';
export const COLOR_MODES: readonly ColorMode[] = ['auto', 'custom'];

// 写成 '#rrggbb' 的三项颜色设置的默认值
export const COLORS = { textColorValue: '#000000', backColorValue: '#ffffff', markColor: '#ffffff' } as const;

// 一项数字设置的范围和默认值
export interface Range {
  min: number;
  max: number;
  fallback: number;
}

// 各项数字设置(键是清单里的键)
export const RANGES = {
  backdrop: { min: 0, max: 1, fallback: 1 },
  markOpacity: { min: 0.1, max: 1, fallback: 1 },
  gripForce: { min: GRIP_MIN, max: 1, fallback: 0.5 },
  holdMs: { min: 0, max: 2000, fallback: HOLD_MS },
  mergeLineGap: { min: 0, max: 3, fallback: PRESETS.standard.lineGap },
  mergeSameRow: { min: 0.1, max: 1, fallback: SHAPE.sameRow },
  mergeTilt: { min: 0, max: 45, fallback: 15 },
  mergeVerticalRatio: { min: 1, max: 3, fallback: SHAPE.verticalRatio },
} as const satisfies Record<string, Range>;

// 译文的显示方式
export interface Display {
  pin: Pin;                 // 留在空间里还是跟着视线
  backdrop: number;         // 译文底色的不透明度，0–1
  align: Align;             // 文字的对齐
  text: Rgb | null;         // 字色；null = 取自截图
  background: Rgb | null;   // 底色；null = 取自截图
  hideOnMove: boolean;      // 推动摇杆时收起译文；仅在译文留在空间里时起作用
  triggerToggle: boolean;   // 取景框没显示时按扳机，译文在原文和译文之间切换
}

// 取景
export interface Framing {
  markColor: Rgb;        // 取景时角标的颜色
  markOpacity: number;   // 角标的不透明度，0.1–1
  gripForce: number;     // 握把力度达到此值(GRIP_MIN–1)方视为按下；仅对可报告力度的手柄生效
  holdMs: number;        // 两侧握把持续按住达到该时长(毫秒，整数)后显示取景框
}

// 识别前对截取位图执行的处理项
export interface Enhance {
  contrast: boolean;   // 提高对比度
  sharpen: boolean;    // 锐化
  denoise: boolean;    // 降噪
}

export interface Settings {
  target: string;             // 目标语言(语言标签)；设置是 auto 时是界面语言
  eye: XrEye;                 // 截图取哪只眼的图像
  merge: Thresholds | null;   // 相邻的行并成段落的条件；null = 不并
  reader: Pack;               // 识别用哪组模型
  blockInput: boolean;        // 取景框显示期间握把和扳机不传给游戏
  threads: number;            // 识别用的线程数
  gpu: boolean;               // 识别在显卡上运行
  keepFailures: boolean;      // 无法测得文字的距离时，将两只眼的图像保存到数据文件夹
  display: Display;
  framing: Framing;
  enhance: Enhance;
}

type Config = Readonly<Record<string, unknown>>;

// 一项数字设置：是数字的夹在范围里，别的值用默认值
function numberOf(config: Config, key: keyof typeof RANGES): number {
  const raw = config[key];
  const { min, max, fallback } = RANGES[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.min(max, Math.max(min, raw)) : fallback;
}

// 一项格式为 '#rrggbb' 的颜色设置：格式无效时使用默认值
function colorOf(config: Config, key: keyof typeof COLORS): Rgb {
  return rgbOf(config[key]) ?? rgbOf(COLORS[key]) ?? [0, 0, 0];
}

// 设置 merge 对应的条件：预设的三档、自定的一档(四项来自设置)，none 是 null；不认识的值按 standard
function mergeOf(config: Config): Thresholds | null {
  const merge: Merge = MERGES.find(m => m === config['merge']) ?? 'standard';
  if (merge === 'none') return null;
  if (merge !== 'custom') return PRESETS[merge];
  return customThresholds({
    lineGap: numberOf(config, 'mergeLineGap'),
    sameRow: numberOf(config, 'mergeSameRow'),
    tiltDegrees: numberOf(config, 'mergeTilt'),
    verticalRatio: numberOf(config, 'mergeVerticalRatio'),
  });
}

// locale 是界面语言
export function readSettings(config: Config, locale: Locale): Settings {
  const target = config['target'];
  return {
    target: typeof target === 'string' && TARGETS.includes(target) ? target : locale,
    eye: config['eye'] === 'right' ? 1 : 0,
    merge: mergeOf(config),
    reader: packOf(config['reader']),
    blockInput: config['blockInput'] !== false,
    threads: threadsOf(config['threads']),
    gpu: config['gpu'] === true,
    keepFailures: config['keepFailures'] === true,
    display: {
      pin: PINS.find(p => p === config['pin']) ?? 'world',
      backdrop: numberOf(config, 'backdrop'),
      align: ALIGNS.find(a => a === config['align']) ?? 'auto',
      text: config['textColor'] === 'custom' ? colorOf(config, 'textColorValue') : null,
      background: config['backColor'] === 'custom' ? colorOf(config, 'backColorValue') : null,
      hideOnMove: config['hideOnMove'] !== false,
      triggerToggle: config['triggerToggle'] === true,
    },
    framing: {
      markColor: colorOf(config, 'markColor'),
      markOpacity: numberOf(config, 'markOpacity'),
      gripForce: numberOf(config, 'gripForce'),
      holdMs: Math.round(numberOf(config, 'holdMs')),
    },
    enhance: {
      contrast: config['contrast'] === true,
      sharpen: config['sharpen'] === true,
      denoise: config['denoise'] === true,
    },
  };
}
