// 手柄输入的约定(SDK 的 PadInput)里的常量和收窄：显示方和手柄输入面板共用。

import type { PadInput, PadKey } from '@konkon-lab/foxpanel-sdk';
import { isObject } from './util.ts';

export const PAD_KEYS: readonly PadKey[] = ['trigger', 'grip', 'high', 'low', 'stick'];
export const PAD_SLOTS = 8;   // 右摇杆的方向数，0 为正上方，按顺时针编号

// 显示方交来的值收窄成手柄输入的一个事件；格式无效时为 null
export function readPad(raw: unknown): PadInput | null {
  if (!isObject(raw)) return null;
  const { kind, hand, key, down, slot } = raw;
  if (kind === 'key') {
    const k = PAD_KEYS.find(x => x === key);
    return (hand === 'left' || hand === 'right') && k && typeof down === 'boolean' ? { kind, hand, key: k, down } : null;
  }
  if (kind !== 'tilt') return null;
  if (slot === null) return { kind, slot };
  return typeof slot === 'number' && Number.isInteger(slot) && slot >= 0 && slot < PAD_SLOTS ? { kind, slot } : null;
}
