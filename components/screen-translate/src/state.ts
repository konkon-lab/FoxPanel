// 主进程部分经 ctx.state 发布、结果面板和主窗口部分读取的状态：格式和读取时的收窄。多端共用，本模块不依赖 Node。

import type { Text } from '@konkon-lab/foxpanel-sdk';
import { readLibrary, type LibraryState } from '../../_shared/pack-state.ts';
import { isObject, isText } from '../../_shared/util.ts';
import { PACKS, type Pack } from './ocr-models.ts';

// 截图的阶段：idle 尚未截图(或已清空)；settling 已隐藏取景框和上次译文，等待若干帧；grabbing 正在获取眼睛图像；
// reading 正在识别文字；translating 正在逐段翻译；done 已全部完成；failed 失败(原因见 fault)
export type ShotPhase = 'idle' | 'settling' | 'grabbing' | 'reading' | 'translating' | 'done' | 'failed';
export const SHOT_PHASES: readonly ShotPhase[] = ['idle', 'settling', 'grabbing', 'reading', 'translating', 'done', 'failed'];

// 截图失败的原因：view 取景矩形不在该眼图像内；image 无法获取图像；ocr 识别失败；show 识别成功但结果无法显示
export type ShotFault = 'view' | 'image' | 'ocr' | 'show';
export const SHOT_FAULTS: readonly ShotFault[] = ['view', 'image', 'ocr', 'show'];

// 段落状态：pending 待翻译或翻译中；done 已有译文；skipped 无需翻译；failed 翻译失败(原因见 fault)
export type ItemStatus = 'pending' | 'done' | 'skipped' | 'failed';
export const ITEM_STATUSES: readonly ItemStatus[] = ['pending', 'done', 'skipped', 'failed'];

// 段落翻译失败的原因：long 过长；unselected 未选用翻译服务；stopped 所选翻译服务未运行；error 翻译服务出错(detail 为错误信息)
export type ItemFault = 'long' | 'unselected' | 'stopped' | 'error';
export const ITEM_FAULTS: readonly ItemFault[] = ['long', 'unselected', 'stopped', 'error'];

// 识别出的一段：original 为原文，太长的只留开头；translated 为译文；detail 为翻译失败原因的英文说明(与日志记录一致)
export type Item =
  | { status: 'pending'; original: string }
  | { status: 'done'; original: string; translated: string }
  | { status: 'skipped'; original: string }
  | { status: 'failed'; original: string; fault: ItemFault; detail: string };

export type ShotState = {
  items: Item[];       // 这次截图的各段，自上而下
  original: boolean;   // 译文页上画的是原文(用扳机切换的)
} & ({ phase: Exclude<ShotPhase, 'failed'> } | { phase: 'failed'; fault: ShotFault });

export const IDLE_SHOT: ShotState = { phase: 'idle', items: [], original: false };

// 所选的翻译服务：id 是它的组件 id，name 是它的名字(组件列表里没有时为 null)；未选用时都为 null。
// prompt：是否使用提示词；未选用或它未运行时为 null
export interface TranslatorInfo {
  id: string | null;
  name: Text | null;
  prompt: boolean | null;
}

export interface Shared {
  connected: boolean;                    // 已连接 SteamVR
  shot: ShotState;
  reader: Pack;                          // 设置中选定的识别模型组
  library: LibraryState<Pack>;           // 模型文件
  engineFault: string | null;            // 识别用的运行库不能用的原因；能用时为 null
  prompt: string;                        // 当前使用的提示词
  promptIsDefault: boolean;              // 当前使用的是默认提示词
  translator: TranslatorInfo;
}

export const isPack = (v: unknown): v is Pack => (PACKS as readonly unknown[]).includes(v);
const textOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const among = <T>(list: readonly T[], v: unknown): T | undefined => list.find(x => x === v);

function readItem(v: unknown): Item | null {
  if (!isObject(v)) return null;
  const { original, translated, detail } = v;
  const status = among(ITEM_STATUSES, v['status']);
  if (typeof original !== 'string' || status === undefined) return null;
  if (status === 'done') return typeof translated === 'string' ? { status, original, translated } : null;
  if (status !== 'failed') return { status, original };
  const fault = among(ITEM_FAULTS, v['fault']);
  return fault !== undefined && typeof detail === 'string' ? { status, original, fault, detail } : null;
}

export function readShot(v: unknown): ShotState | null {
  if (!isObject(v) || !Array.isArray(v['items'])) return null;
  const phase = among(SHOT_PHASES, v['phase']);
  const read = v['items'].map(readItem);
  const items = read.filter(i => i !== null);
  const { original } = v;
  if (phase === undefined || items.length < read.length || typeof original !== 'boolean') return null;
  if (phase !== 'failed') return { phase, items, original };
  const fault = among(SHOT_FAULTS, v['fault']);
  return fault === undefined ? null : { phase, fault, items, original };
}

function readTranslator(v: unknown): TranslatorInfo | null {
  if (!isObject(v)) return null;
  const { id, name, prompt } = v;
  if (!textOrNull(id) || (name !== null && !isText(name)) || (prompt !== null && typeof prompt !== 'boolean')) return null;
  return { id, name, prompt };
}

// 读到的状态；有一项格式不对时为 null
export function readState(v: unknown): Shared | null {
  if (!isObject(v)) return null;
  const { connected, reader, engineFault, prompt, promptIsDefault } = v;
  const shot = readShot(v['shot']);
  const library = readLibrary(v['library'], isPack);
  const translator = readTranslator(v['translator']);
  if (typeof connected !== 'boolean' || !shot || !isPack(reader) || !library || !translator) return null;
  if (!textOrNull(engineFault) || typeof prompt !== 'string' || typeof promptIsDefault !== 'boolean') return null;
  return { connected, shot, reader, library, engineFault, prompt, promptIsDefault, translator };
}
