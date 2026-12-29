// 候选栏和展开的候选共用的：展开开关、列候选还是联想词、语音输入期间显示的文字、点选、字体取决于哪几项、数一行(一页)放得下几个。

import type { CandidateItem, KbService, KeyboardState } from '@konkon-lab/foxpanel-sdk';
import { reactive } from 'vue';
import { CandidateBook, type ReadCandidates } from './book.ts';

export const ui = reactive({
  expanded: false,     // 候选展开
});

// 候选的字体随输入语言(当前模式的 lang)和界面语言而定：任一项变化时，重新测量一行、一页可容纳的候选数
export const fontKey = (kb: Pick<KeyboardState, 'mode' | 'uiLang'>): string => `${kb.mode.lang} ${kb.uiLang}`;

// 候选栏里列的是联想词：没有候选而有联想词
export const predicting = (kb: Pick<KeyboardState, 'candidates' | 'predictions'>): boolean => !kb.candidates.length && kb.predictions.length > 0;

// 键盘状态里这一批候选的目录，没有候选时是联想词的(标识为它在联想词里的位置，不续取)；只读状态里候选和联想词的三项，别的项变了不重建
export const bookOf = (kb: Pick<KeyboardState, 'candidates' | 'candidatesNext' | 'predictions'>, read: ReadCandidates): CandidateBook =>
  (predicting(kb) ? new CandidateBook(kb.predictions.map((text, index) => ({ index, text })), null, read) : new CandidateBook(kb.candidates, kb.candidatesNext, read));

// 候选栏显示的这一次语音输入识别出的文字：said 是已说完的，partial 是正在说的半句；hint = 等待结果且尚无文字，显示一行说明。
// 仅由语音输入按钮开始的一次显示(从开始到结果到齐)，其余时候为 null
export function speechOf(kb: Pick<KeyboardState, 'dictationRun' | 'dictation'>): { said: string; partial: string; hint: boolean } | null {
  const run = kb.dictationRun;
  if (!run || run.hold) return null;
  return { said: run.said, partial: kb.dictation, hint: run.waiting && !run.said };
}

// 点了目录里的一项：候选按标识选，联想词按文字选
export function pick(kb: Pick<KbService, 'state' | 'act'>, item: CandidateItem): void {
  kb.act(predicting(kb.state) ? { kind: 'predict', text: item.text } : { kind: 'select', index: item.index });
}

// el 的子元素排成一行(x)或一页(y)，从头数完整放得下几个
export function countFit(el: HTMLElement, axis: 'x' | 'y'): number {
  const room = axis === 'x' ? el.clientWidth : el.clientHeight;
  let n = 0;
  for (const c of Array.from(el.children) as HTMLElement[]) {
    const end = axis === 'x' ? c.offsetLeft + c.offsetWidth : c.offsetTop + c.offsetHeight;
    if (end > room) break;
    n++;
  }
  return n;
}
