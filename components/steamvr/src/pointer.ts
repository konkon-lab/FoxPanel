// 手柄指针：取不到指尖时记的那一行日志。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Mat34 } from '../../_shared/openvr/mat.ts';

// 一只手柄的模型和模型里的指尖
export interface Tip {
  model: string;      // 手柄模型的名字；读不到时为空串
  mat: Mat34 | null;  // 指尖相对手柄的变换；取不到时为 null
}

// 一只手(hand：left / right)取不到指尖时记的一行错误：这只手指不了面板；取到了时为 null(手柄模型名由 VR 运行时记)
export function tipNote(hand: string, tip: Tip): { text: string; level: LogLevel } | null {
  if (tip.mat) return null;
  if (!tip.model) return { text: `${hand} controller has no render model name, this hand cannot point`, level: 'error' };
  return { text: `${hand} controller model ${tip.model} has no tip, this hand cannot point`, level: 'error' };
}
