// 待合成文本：移除无法朗读的字符，长数字逐位朗读，按标点切分为引擎单次可完成的若干段；按文本判断语言，按文本长度确定音频帧数上限。

// 引擎会说的语言(语言标签)
export const LANGUAGES = ['zh', 'ja', 'en', 'ko', 'de', 'fr', 'ru', 'pt', 'es', 'it'] as const;
export type Language = typeof LANGUAGES[number];

const FRAMES_PER_SEC = 12.5;   // 引擎一秒音频的帧数
const PIECE_CHARS = 80;               // 每段的最大字数：确保连同参考音频可容纳于引擎缓存
const MIN_FRAMES = 40;                // 每段音频帧数上限的最小值(3.2 秒)
const MAX_FRAMES = 600;               // 每段音频帧数上限的最大值(48 秒)
const CHAR_SEC = 0.4;                 // 每字的最长计算时长(秒)
const EXTRA_SEC = 2;                  // 再加上的余量(秒)：开头的停顿和语气

const DIGITS = '零一二三四五六七八九';
const LONG_NUMBER = /(?<![\d.])\d{5,}(?![\d.元块万亿个人次米年])/g;   // 五位以上、无单位的整数，如房间号、电话号码等

// 去掉引擎当成控制记号的 <|…|>、表情和它们的连接符，空白并成一个；中文里的长数字换成逐位的汉字
export function clean(text: string, language: Language): string {
  const plain = text.replace(/<\|[^|]*\|>/g, ' ').replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u{FE0F}\u{200D}\u{20E3}\u{1F3FB}-\u{1F3FF}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return language === 'zh' ? plain.replace(LONG_NUMBER, n => [...n].map(d => DIGITS[Number(d)]).join('')) : plain;
}

// 是否包含可朗读的字符(字母、汉字、数字)
export const readable = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

// 按文字判断语言：有假名是日语，有谚文是韩语，有汉字是汉语，有西里尔字母是俄语，其余按英语
export function languageOf(text: string): Language {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (/\p{Script=Hangul}/u.test(text)) return 'ko';
  if (/\p{Script=Han}/u.test(text)) return 'zh';
  if (/\p{Script=Cyrillic}/u.test(text)) return 'ru';
  return 'en';
}

// 设置里的语言；不认识的值(包括自动)为 null
export const languageSetting = (raw: unknown): Language | null => LANGUAGES.find(l => l === raw) ?? null;

// 在 marks 里的标点后面断开，标点留在前一段
const cut = (text: string, marks: RegExp): string[] => text.split(marks).map(s => s.trim()).filter(Boolean);

// 相邻的几小段并成不超过 PIECE_CHARS 的一段
function join(parts: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    const last = out.at(-1);
    if (last !== undefined && [...last].length + [...p].length < PIECE_CHARS) out[out.length - 1] = /[\p{Script=Latin}\p{Script=Cyrillic}.,!?]$/u.test(last) ? `${last} ${p}` : last + p;
    else out.push(p);
  }
  return out;
}

// 切分为引擎单次可完成的若干段：依次按句末标点、逗号与顿号切分，仍超长的按字数强制切分
export function pieces(text: string): string[] {
  const long = (s: string): boolean => [...s].length > PIECE_CHARS;
  if (!long(text)) return [text];
  const sentences = join(cut(text, /(?<=[。！？!?…]|\.\s)/u));
  return sentences.flatMap(s => (long(s) ? join(cut(s, /(?<=[，、；：,;:])/u)) : [s])).flatMap(s => {
    const chars = [...s];
    return long(s) ? Array.from({ length: Math.ceil(chars.length / PIECE_CHARS) }, (_, i) => chars.slice(i * PIECE_CHARS, (i + 1) * PIECE_CHARS).join('')) : [s];
  });
}

// 单段文本允许引擎生成的最大帧数：引擎可能无法自行结束，达到上限即截断
export function framesFor(text: string): number {
  return Math.min(MAX_FRAMES, Math.max(MIN_FRAMES, Math.round(([...text].length * CHAR_SEC + EXTRA_SEC) * FRAMES_PER_SEC)));
}
