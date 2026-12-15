// 不提交翻译服务的段落：仅含数字和符号的，以及可由文字种类判定已为目标语言的。
// 拉丁字母、西里尔字母的原文无法由文字种类区分语言，一律照常翻译。

// symbols：数字、符号；same：已经是目标语言
export type Skip = 'symbols' | 'same';

const LETTER = /\p{L}/gu;
const HAN = /\p{Script=Han}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HANGUL = /\p{Script=Hangul}/gu;
const LETTERS_MIN = 2;      // 不含汉字、假名、谚文的段落中，字母数少于此值的视为数字和符号
const HANGUL_SHARE = 0.5;   // 目标是韩语时，谚文占全部字母的比例不小于它算已经是韩语

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

// target 是目标语言的语言标签；要翻译的为 null
export function skipOf(text: string, target: string): Skip | null {
  const letters = count(text, LETTER);
  const han = count(text, HAN);
  const kana = count(text, KANA);
  const hangul = count(text, HANGUL);
  if (han + kana + hangul === 0) return letters < LETTERS_MIN ? 'symbols' : null;
  const language = target.toLowerCase().split('-')[0] ?? '';
  if (language === 'ja') return kana > 0 ? 'same' : null;
  if (language === 'ko') return hangul >= letters * HANGUL_SHARE ? 'same' : null;
  if (language === 'zh' || language === 'yue') return han === letters ? 'same' : null;
  return null;
}
