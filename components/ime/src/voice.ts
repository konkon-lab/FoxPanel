// 语音输入提供方发布的状态里给键盘面板看的两项(音量、自动结束的倒计时)的收窄。

import type { DictationState } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';

type Voice = Pick<DictationState, 'level' | 'ending'>;

const NONE: Voice = { level: null, ending: null };

// raw = 提供方发布的状态。音量夹在 0–1，不是数字时为 null；倒计时的两项须为有限的非负数、总时长大于 0，剩余时间不超过总时长
export function readVoice(raw: unknown): Voice {
  if (!isObject(raw)) return NONE;
  const { level, ending } = raw;
  const left = isObject(ending) ? ending['left'] : null;
  const span = isObject(ending) ? ending['span'] : null;
  const counting = typeof left === 'number' && typeof span === 'number' && Number.isFinite(left) && Number.isFinite(span) && left >= 0 && span > 0;
  return {
    level: typeof level === 'number' && Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : null,
    ending: counting ? { left: Math.min(left, span), span } : null,
  };
}
