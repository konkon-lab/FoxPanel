// 键盘上只显示图标或随状态变化的键的读屏名字：自己画键的键盘部件(按键渲染、九宫格)共用。

import type { Text } from '@konkon-lab/foxpanel-sdk';

export const KEY_NAMES = {
  backspace: { 'zh-Hans': '退格', 'zh-Hant': '退格', ja: 'バックスペース', en: 'Backspace', ko: '백스페이스' },
  space: { 'zh-Hans': '空格', 'zh-Hant': '空格', ja: 'スペース', en: 'Space', ko: '스페이스' },
  lang: { 'zh-Hans': '切换语言', 'zh-Hant': '切換語言', ja: '言語を切り替え', en: 'Switch language', ko: '언어 전환' },
  mode: { 'zh-Hans': '切换模式', 'zh-Hant': '切換模式', ja: 'モードを切り替え', en: 'Switch mode', ko: '모드 전환' },
} satisfies Record<string, Text>;
