// 按住空格说话：自己画键的键盘部件(按键渲染、九宫格)共用。空格按住满 HOLD_MS 开始语音输入，松开结束；不满即松开仍是一个空格。

import type { KbService } from '@konkon-lab/foxpanel-sdk';

export const HOLD_MS = 400;   // 空格按住满此时长开始语音输入(毫秒)

// 一个键区的空格的按住状态
export interface SpaceHold {
  // 空格按下。返回 true = 由按住说话接管：此时不输入空格、不连发，等待松开；false = 按住说话不可用，调用方按平常的空格处理
  down(): boolean;
  // 鼠标(扳机)松开，不论指针是否仍在空格上：未满 HOLD_MS 时输入一个空格，已开始语音输入时结束它
  up(): void;
  // 键区卸载：不输入空格，已开始的语音输入结束
  cancel(): void;
}

// 按住说话是否可用：设置已开启、语音输入可用且不在语音输入中、不在输入中(有输入串或候选时空格用于选词)
export function canHold(kb: KbService['state']): boolean {
  return kb.settings.holdToDictate && kb.canDictate && !kb.dictating && !kb.composition && !kb.candidates.length;
}

// tap = 输入一个空格；speaking 在开始和结束按住说话时调用(键区据此画出空格按住的样子)
export function spaceHold(kb: Pick<KbService, 'state' | 'act'>, tap: () => void, speaking: (on: boolean) => void): SpaceHold {
  let timer: ReturnType<typeof setTimeout> | undefined;   // 按下后等待满 HOLD_MS
  let on = false;                                         // 已开始按住说话

  const finish = (): void => {
    if (!on) return;
    on = false;
    speaking(false);
    kb.act({ kind: 'dictateHold', on: false });
  };

  return {
    down() {
      if (timer !== undefined || on) return true;
      if (!canHold(kb.state)) return false;
      timer = setTimeout(() => {
        timer = undefined;
        on = true;
        speaking(true);
        kb.act({ kind: 'dictateHold', on: true });
      }, HOLD_MS);
      return true;
    },
    up() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        tap();
      }
      finish();
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      finish();
    },
  };
}
