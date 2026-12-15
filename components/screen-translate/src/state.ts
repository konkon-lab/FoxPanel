// 主进程部分发给结果面板和主窗口部分的状态：格式和收到之后的收窄。多端共用，本模块不依赖 Node。

import type { Text } from '@konkon-lab/foxpanel-sdk';
import { readDownloadFault, type DownloadFault } from '../../_shared/download-fault.ts';
import { isObject } from '../../_shared/util.ts';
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

// 段落翻译失败的原因：long 过长；translator 无可用的翻译服务；error 翻译服务出错(detail 为错误信息)
export type ItemFault = 'long' | 'translator' | 'error';
export const ITEM_FAULTS: readonly ItemFault[] = ['long', 'translator', 'error'];

// 识别出的一段
export interface Item {
  original: string;            // 原文；太长的只留开头
  translated: string | null;   // 译文；status 不是 done 时为 null
  status: ItemStatus;
  fault: ItemFault | null;     // status 不是 failed 时为 null
  detail: string | null;       // 翻译失败原因的英文说明(与日志记录一致)；无时为 null
}

export interface ShotState {
  phase: ShotPhase;
  fault: ShotFault | null;     // phase 不是 failed 时为 null
  items: Item[];               // 这次截图的各段，自上而下
  original: boolean;           // 译文页上画的是原文(用扳机切换的)
}

export const IDLE_SHOT: ShotState = { phase: 'idle', fault: null, items: [], original: false };

// 一组识别模型的文件：total 为全部文件的字节数，have 为已下载的字节数
export interface PackState {
  pack: Pack;
  total: number;
  have: number;
  ready: boolean;
  removable: boolean;          // 磁盘上存在仅属于该组的文件，可删除
}

// 生效的翻译服务：id 是它的组件 id，name 是它的名字；没有生效的时都为 null。
// prompt：是否使用提示词；无生效的翻译服务或其尚未发布状态时为 null
export interface TranslatorInfo {
  id: string | null;
  name: Text | null;
  prompt: boolean | null;
}

export interface Shared {
  connected: boolean;                    // 已连接 SteamVR
  shot: ShotState;
  reader: Pack;                          // 设置中选定的识别模型组
  packs: PackState[];
  downloading: Pack | null;
  downloadFault: DownloadFault | null;   // 最近一次下载失败的原因
  engineFault: string | null;            // 识别用的运行库不能用的原因；能用时为 null
  prompt: string;                        // 当前使用的提示词
  promptIsDefault: boolean;              // 当前使用的是默认提示词
  translator: TranslatorInfo;
}

export const isPack = (v: unknown): v is Pack => (PACKS as readonly unknown[]).includes(v);
// 一段文字，或各界面语言各一段
const isText = (v: unknown): v is Text => typeof v === 'string' || (isObject(v) && Object.values(v).every(x => typeof x === 'string'));
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const textOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const among = <T>(list: readonly T[], v: unknown): T | undefined => list.find(x => x === v);

function readItem(v: unknown): Item | null {
  if (!isObject(v)) return null;
  const { original, translated, detail } = v;
  const status = among(ITEM_STATUSES, v['status']);
  const fault = v['fault'] === null ? null : among(ITEM_FAULTS, v['fault']);
  if (typeof original !== 'string' || !textOrNull(translated) || !textOrNull(detail) || status === undefined || fault === undefined) return null;
  return { original, translated, status, fault, detail };
}

export function readShot(v: unknown): ShotState | null {
  if (!isObject(v) || !Array.isArray(v['items'])) return null;
  const phase = among(SHOT_PHASES, v['phase']);
  const fault = v['fault'] === null ? null : among(SHOT_FAULTS, v['fault']);
  const items = v['items'].map(readItem);
  const { original } = v;
  if (phase === undefined || fault === undefined || items.includes(null) || typeof original !== 'boolean') return null;
  return { phase, fault, items: items.filter(i => i !== null), original };
}

function readPack(v: unknown): PackState | null {
  if (!isObject(v) || !isPack(v['pack']) || !isCount(v['total']) || !isCount(v['have']) || typeof v['ready'] !== 'boolean' || typeof v['removable'] !== 'boolean') return null;
  return { pack: v['pack'], total: v['total'], have: v['have'], ready: v['ready'], removable: v['removable'] };
}

function readTranslator(v: unknown): TranslatorInfo | null {
  if (!isObject(v)) return null;
  const { id, name, prompt } = v;
  if (!textOrNull(id) || (name !== null && !isText(name)) || (prompt !== null && typeof prompt !== 'boolean')) return null;
  return { id, name, prompt };
}

// 总线上收到的状态；有一项格式不对时为 null
export function readState(v: unknown): Shared | null {
  if (!isObject(v) || !Array.isArray(v['packs'])) return null;
  const { connected, reader, downloading, engineFault, prompt, promptIsDefault } = v;
  const shot = readShot(v['shot']);
  const packs = v['packs'].map(readPack);
  const translator = readTranslator(v['translator']);
  if (typeof connected !== 'boolean' || !shot || !isPack(reader) || packs.includes(null) || !translator) return null;
  if ((downloading !== null && !isPack(downloading)) || !textOrNull(engineFault) || typeof prompt !== 'string' || typeof promptIsDefault !== 'boolean') return null;
  return {
    connected, shot, reader, packs: packs.filter(p => p !== null), downloading, downloadFault: readDownloadFault(v['downloadFault']),
    engineFault, prompt, promptIsDefault, translator,
  };
}
