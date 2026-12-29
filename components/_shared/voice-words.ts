// 按住说话的浮窗上的文字，按界面语言分。

import type { UiLang } from '@konkon-lab/foxpanel-sdk';

export const VOICE_TEXT = {
  'zh-Hans': { listening: '正在收音', release: '松开结束', recognizing: '正在识别' },
  'zh-Hant': { listening: '正在收音', release: '放開結束', recognizing: '正在辨識' },
  ja: { listening: '音声を聞いています', release: '離すと終了', recognizing: '認識中' },
  en: { listening: 'Listening', release: 'Release to stop', recognizing: 'Recognizing' },
  ko: { listening: '듣는 중', release: '손을 떼면 종료', recognizing: '인식 중' },
} satisfies Record<UiLang, Record<string, string>>;
