// 手柄输入期间的语言(纯函数)：进入时切换到九宫格语言，退出时切回原来的语言。
// 原来的语言由主进程部分保存在组件数据中，页面重载、程序退出后仍可切回。

import type { ImePack } from '@konkon-lab/foxpanel-sdk';
import { t9Of } from './flow.ts';

export interface LangState {
  shown: boolean;          // 手柄输入面板正在显示(处于手柄输入)
  entered: boolean;        // 本次显示已处理过切换
  kept: string | null;     // 待切回的语言；没有时为 null
}

// 键盘状态中使用的部分
export interface LangView {
  lang: string;
  packs: readonly ImePack[];
}

// 根据当前状态计算新的状态和需切换到的语言(null = 不切换)。键盘状态尚未就绪时不处理
export function langStep(state: LangState, kb: LangView | null): { state: LangState; lang: string | null } {
  if (!kb || kb.packs.length === 0) return { state, lang: null };
  const t9 = t9Of(kb.packs, kb.lang)?.id ?? null;
  if (state.shown) {
    if (state.entered || t9 === null) return { state, lang: null };
    if (kb.lang === t9) return { state: { ...state, entered: true }, lang: null };
    return { state: { shown: true, entered: true, kept: kb.lang }, lang: t9 };
  }
  const { kept } = state;
  // 期间已换成别的语言、原来的语言已停用时不切回
  const back = kept !== null && kb.lang === t9 && kb.packs.some(p => p.id === kept);
  return { state: { shown: false, entered: false, kept: null }, lang: back ? kept : null };
}
