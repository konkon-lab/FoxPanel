// 布局名 t9-keys 约定的键位：九宫格上的八组字母各发给输入法哪个键位。提供和使用这个布局名的预装组件都以它为准，
// 九宫格拼音的方案文件和它的一致由 test/t9.test.ts 核对。

import type { KeyCode } from '@konkon-lab/foxpanel-sdk';

export const T9_KEYS = 't9-keys';   // 布局名：九宫格

// 九宫格上各组字母所在键的数字
export type T9Digit = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

export interface T9Group {
  letters: string;   // 键上的字母组
  code: KeyCode;     // 发给输入法的键位：该组的第一个字母
}

// 键盘上自左而右、自上而下的次序
export const T9_DIGITS: readonly T9Digit[] = ['2', '3', '4', '5', '6', '7', '8', '9'];

export const T9_GROUPS: Readonly<Record<T9Digit, T9Group>> = {
  2: { letters: 'ABC', code: 'KeyA' },
  3: { letters: 'DEF', code: 'KeyD' },
  4: { letters: 'GHI', code: 'KeyG' },
  5: { letters: 'JKL', code: 'KeyJ' },
  6: { letters: 'MNO', code: 'KeyM' },
  7: { letters: 'PQRS', code: 'KeyP' },
  8: { letters: 'TUV', code: 'KeyT' },
  9: { letters: 'WXYZ', code: 'KeyW' },
};
