// 页面上的文字：按键牌上的键名和摇杆说明、轮盘上的功能格、输入栏的提示。按界面语言选用。

import type { Text } from '@konkon-lab/foxpanel-sdk';

export const WORDS = {
  trigger: { 'zh-Hans': '扳机', 'zh-Hant': '扳機', ja: 'トリガー', en: 'Trigger', ko: '트리거' },
  grip: { 'zh-Hans': '握把', 'zh-Hant': '握把', ja: 'グリップ', en: 'Grip', ko: '그립' },
  pressStick: { 'zh-Hans': '按摇杆', 'zh-Hant': '按搖桿', ja: 'スティック押し', en: 'Press stick', ko: '스틱 누르기' },
  pushStick: { 'zh-Hans': '推摇杆', 'zh-Hant': '推搖桿', ja: 'スティック倒し', en: 'Push stick', ko: '스틱 밀기' },
  leave: { 'zh-Hans': '退出', 'zh-Hant': '退出', ja: '終了', en: 'Exit', ko: '종료' },
  pick: { 'zh-Hans': '选择', 'zh-Hant': '選擇', ja: '選択', en: 'Pick', ko: '선택' },
  erase: { 'zh-Hans': '删除', 'zh-Hant': '刪除', ja: '削除', en: 'Delete', ko: '삭제' },
  send: { 'zh-Hans': '发送', 'zh-Hant': '傳送', ja: '送信', en: 'Send', ko: '전송' },
  space: { 'zh-Hans': '空格', 'zh-Hant': '空格', ja: 'スペース', en: 'Space', ko: '공백' },
  digits: { 'zh-Hans': '123', 'zh-Hant': '123', ja: '123', en: '123', ko: '123' },
  pinyin: { 'zh-Hans': '拼音', 'zh-Hant': '拼音', ja: 'ピンイン', en: 'Pinyin', ko: '병음' },
  more: { 'zh-Hans': '更多', 'zh-Hant': '更多', ja: '次へ', en: 'More', ko: '더 보기' },
  back: { 'zh-Hans': '返回', 'zh-Hant': '返回', ja: '戻る', en: 'Back', ko: '이전' },
  noT9: {
    'zh-Hans': '需要启用九宫格语言', 'zh-Hant': '需要啟用九宮格語言', ja: '9キー入力の言語を有効にしてください',
    en: 'Turn on a nine-key language', ko: '9키 입력 언어를 켜 주세요',
  },
  notReady: { 'zh-Hans': '输入法正在准备', 'zh-Hant': '輸入法正在準備', ja: '入力エンジンを準備しています', en: 'The input engine is getting ready', ko: '입력기를 준비하고 있습니다' },
  failed: {
    'zh-Hans': '输入引擎无法使用，原因见运行日志', 'zh-Hant': '輸入引擎無法使用，原因見執行日誌', ja: '入力エンジンを使用できません。実行ログを参照',
    en: 'Input engine unavailable. See Logs', ko: '입력기를 사용할 수 없습니다. 실행 로그 참조',
  },
} satisfies Record<string, Text>;

export type Word = keyof typeof WORDS;
