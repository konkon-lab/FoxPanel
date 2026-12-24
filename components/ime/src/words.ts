// 输入法的页面部分在键盘面板上显示的文字，按界面语言分。

import type { KeyboardStatus, UiLang } from '@konkon-lab/foxpanel-sdk';

// 输入引擎不能用时的提示：部署中、无法使用
export const TEXT: Record<UiLang, Record<Exclude<KeyboardStatus, 'ready'>, string>> = {
  'zh-Hans': { deploying: '输入法部署中…', failed: '输入引擎无法使用，当前语言无法输入文字，可切换到其他语言。原因见运行日志' },
  'zh-Hant': { deploying: '輸入法部署中…', failed: '輸入引擎無法使用，目前的語言無法輸入文字，可切換到其他語言。原因見執行日誌' },
  ja: { deploying: '入力エンジン準備中…', failed: '入力エンジンを使用できないため、この言語では入力できません。ほかの言語に切り替えられます。原因は実行ログに記録されています' },
  en: { deploying: 'Preparing input engine…', failed: 'The input engine is unavailable, so this language cannot type. You can switch to another language. See Logs for the reason' },
  ko: { deploying: '입력기 준비 중…', failed: '입력기를 사용할 수 없어 이 언어로는 입력할 수 없습니다. 다른 언어로 전환할 수 있습니다. 원인은 실행 로그에 있습니다' },
};
