// 候选栏和展开的候选共用的：展开开关、字形用的输入语言、数一行(一页)放得下几个。

import type { KeyboardState } from '@konkon-lab/foxpanel-sdk';
import { reactive } from 'vue';
import { CandidateBook, type ReadCandidates } from './book.ts';

export const ui = reactive({
  expanded: false,     // 候选展开
});

// 输入语言(模式自己的优先，如繁体)：候选栏和展开的候选把它写进自己元素的 lang，字形跟着它
export const inputLang = (kb: Pick<KeyboardState, 'mode' | 'pack'>): string => kb.mode.lang ?? kb.pack.lang;

// 候选的字体跟输入语言和界面语言：哪个变了，一行、一页放得下几个都要重量
export const fontKey = (kb: Pick<KeyboardState, 'mode' | 'pack' | 'uiLang'>): string => `${inputLang(kb)} ${kb.uiLang}`;

// 键盘状态里这一批候选的目录；只读状态里候选的两项，别的项变了不重建
export const bookOf = (kb: Pick<KeyboardState, 'candidates' | 'candidatesNext'>, read: ReadCandidates): CandidateBook =>
  new CandidateBook(kb.candidates, kb.candidatesNext, read);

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
