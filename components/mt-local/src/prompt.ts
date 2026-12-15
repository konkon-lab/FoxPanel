// 给模型的提示词：目标语言写中文名，原文里出现了用语表里的词时把它的译法写在前面。

import { canonicalTag, languageName } from '../../_shared/language.ts';

// VR 中常用且模型仅凭单句容易误译的词：中文 → 各目标语言(语言标签中的语言子标签)的译法
const TERMS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  头显: { en: 'headset', ja: 'ヘッドセット', ko: '헤드셋' },
  手柄: { en: 'controller', ja: 'コントローラー', ko: '컨트롤러' },
  基站: { en: 'base station', ja: 'ベースステーション', ko: '베이스 스테이션' },
  追踪器: { en: 'tracker', ja: 'トラッカー', ko: '트래커' },
  全身追踪: { en: 'full-body tracking', ja: 'フルボディトラッキング', ko: '풀 바디 트래킹' },
};

// 把 text 翻译成 target(语言标签)的提示词；无法识别目标语言时为 null
export function promptFor(text: string, target: string): string | null {
  const tag = canonicalTag(target);
  const name = languageName(target, 'zh-Hans');
  if (tag === null || name === null) return null;
  const { language } = new Intl.Locale(tag);
  const known = Object.entries(TERMS).flatMap(([term, to]) => {
    const translated = to[language];
    return translated !== undefined && text.includes(term) ? [`${term} 翻译成 ${translated}`] : [];
  });
  const terms = known.length ? `参考下面的翻译：\n${known.join('\n')}\n` : '';
  return `${terms}将以下文本翻译为${name}，注意只需要输出翻译后的结果，不要额外解释：\n\n${text}`;
}
