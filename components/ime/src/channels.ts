// 输入法组件主进程部分和主窗口部分之间往来的数据和收窄：语言信息和搜狗词库的导入情况(LangsInfo)经 ctx.state 发布，操作经总线频道
// (总线是公共的，别的组件也能往这些频道发)。
import type { Labels } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';

export const MODE = 'yanuo.ime/mode';             // 主窗口 → 主进程：{ id: 语言组件 id, mode: 模式 id }
export const SOGOU = 'yanuo.ime/sogou';           // 主窗口 → 主进程：导入搜狗词库

// 搜狗词库的导入情况
export interface SogouState {
  words: number;          // 已导入的词条数，0 = 未导入
  importing: boolean;     // 正在导入
  error: string | null;   // 本次加载以来最近一次导入失败的原因(给用户看)；未失败、再次导入时为 null
}

export interface LangsInfo {
  langs: { id: string; pinyin: boolean; modes: { id: string; label: Labels }[] }[];   // 全部能用的语言
  modes: Record<string, string>;   // 各语言当前的模式
  sogou: SogouState;
}

const isStrings = (v: unknown): v is Record<string, string> => isObject(v) && Object.values(v).every(x => typeof x === 'string');
const isLabels = (v: unknown): v is Labels => typeof v === 'string' || isStrings(v);
const isMode = (v: unknown): v is LangsInfo['langs'][number]['modes'][number] => isObject(v) && typeof v['id'] === 'string' && isLabels(v['label']);
const isLang = (v: unknown): v is LangsInfo['langs'][number] =>
  isObject(v) && typeof v['id'] === 'string' && typeof v['pinyin'] === 'boolean' && Array.isArray(v['modes']) && v['modes'].every(isMode);
const isSogou = (v: unknown): v is SogouState =>
  isObject(v) && typeof v['words'] === 'number' && typeof v['importing'] === 'boolean' && (v['error'] === null || typeof v['error'] === 'string');

// 主进程部分发布的语言信息；格式不正确时返回 null
export function parseLangsInfo(v: unknown): LangsInfo | null {
  if (!isObject(v)) return null;
  const { langs, modes, sogou } = v;
  if (!Array.isArray(langs) || !langs.every(isLang)) return null;
  if (!isStrings(modes) || !isSogou(sogou)) return null;
  return { langs, modes, sogou };
}
