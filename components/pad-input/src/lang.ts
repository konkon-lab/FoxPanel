// 手柄输入期间的语言(纯函数)：进入时切换到九宫格语言，退出时切回原来的语言。
// 原来的语言由主进程部分保存在组件数据中，组件重载、程序退出后仍可切回。

import type { ImePack } from '@konkon-lab/foxpanel-sdk';
import { t9Of } from './flow.ts';

export interface LangState {
  entered: boolean;        // 本次手柄输入已处理过切换
  kept: string | null;     // 待切回的语言；没有时为 null
}

// 键盘状态中使用的部分
export interface LangView {
  lang: string;
  packs: readonly ImePack[];
}

// 根据是否处于手柄输入(on)和键盘状态计算新的状态和需切换到的语言(null = 不切换)。键盘状态尚未就绪时不处理
export function langStep(state: LangState, on: boolean, kb: LangView | null): { state: LangState; lang: string | null } {
  if (!kb || kb.packs.length === 0) return { state, lang: null };
  const t9 = t9Of(kb.packs, kb.lang)?.id ?? null;
  const { kept } = state;
  if (on) {
    if (state.entered || t9 === null) return { state, lang: null };
    if (kb.lang === t9) return { state: { entered: true, kept }, lang: null };
    return { state: { entered: true, kept: kb.lang }, lang: t9 };
  }
  // 没有待切回的语言、期间已换成别的语言时不切回
  if (kept === null || kb.lang !== t9) return { state: { entered: false, kept: null }, lang: null };
  // 原来的语言不在键盘的语言中(外接输入引擎尚未登记、语言已停用)：保留，待其可用时切回
  if (!kb.packs.some(p => p.id === kept)) return { state: { entered: false, kept }, lang: null };
  return { state: { entered: false, kept: null }, lang: kept };
}
