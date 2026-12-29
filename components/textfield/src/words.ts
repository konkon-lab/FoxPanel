// 输入框上的文字，按界面语言分。ending 里的 {n} 替换为秒数。

import type { UiLang } from '@konkon-lab/foxpanel-sdk';

export const TEXT = {
  'zh-Hans': { clear: '清空', copy: '复制', dictate: '语音输入', send: '发送', listening: '正在收音', silent: '没有声音', ending: '{n} 秒后结束', recognizing: '正在识别' },
  'zh-Hant': { clear: '清空', copy: '複製', dictate: '語音輸入', send: '傳送', listening: '正在收音', silent: '沒有聲音', ending: '{n} 秒後結束', recognizing: '正在辨識' },
  ja: { clear: 'クリア', copy: 'コピー', dictate: '音声入力', send: '送信', listening: '音声を聞いています', silent: '音声がありません', ending: '{n} 秒後に終了', recognizing: '認識中' },
  en: { clear: 'Clear', copy: 'Copy', dictate: 'Voice input', send: 'Send', listening: 'Listening', silent: 'No sound', ending: 'Stops in {n} s', recognizing: 'Recognizing' },
  ko: { clear: '지우기', copy: '복사', dictate: '음성 입력', send: '전송', listening: '듣는 중', silent: '소리가 없습니다', ending: '{n}초 후 종료', recognizing: '인식 중' },
} satisfies Record<UiLang, Record<string, string>>;
