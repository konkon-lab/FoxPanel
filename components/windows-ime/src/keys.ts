// 键盘的键位 → Win32 虚拟键码。

import type { KeyCode } from '@konkon-lab/foxpanel-sdk';

// 字母和数字以外的键位；标点对应全键盘上的按键位置
const VIRTUAL_KEYS: Record<Exclude<KeyCode, `Key${string}` | `Digit${number}`>, number> = {
  Backquote: 0xc0, Minus: 0xbd, Equal: 0xbb, BracketLeft: 0xdb, BracketRight: 0xdd, Backslash: 0xdc,
  Semicolon: 0xba, Quote: 0xde, Comma: 0xbc, Period: 0xbe, Slash: 0xbf,
  Space: 0x20, Backspace: 0x08, Delete: 0x2e, Tab: 0x09, Enter: 0x0d, Home: 0x24,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28,
};

export function virtualKey(code: KeyCode): number {
  if (code.startsWith('Key') || code.startsWith('Digit')) return code.charCodeAt(code.length - 1);
  return VIRTUAL_KEYS[code as keyof typeof VIRTUAL_KEYS];
}
