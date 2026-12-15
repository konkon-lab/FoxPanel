// 提示词：随每段原文一起交给翻译服务的一段说明。存于组件数据，未保存或保存值为空时使用默认提示词。

export const PROMPT_KEY = 'prompt';   // 组件数据里的键
export const PROMPT_CHARS = 1000;     // 提示词的最大字数，超出部分截去

export const DEFAULT_PROMPT = 'The text was read from a VR game screen by OCR and may contain recognition errors. Translate its meaning naturally, keep line breaks, and output only the translation.';

// 将文字规整为提示词：去除首尾空白，超过 PROMPT_CHARS 字的截取至该长度；非文字或去除空白后为空时为 null
export function cleanPrompt(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = [...raw.trim()].slice(0, PROMPT_CHARS).join('').trim();
  return text === '' ? null : text;
}

// 组件数据中保存的提示词；未保存或保存值无效时为默认提示词
export const readPrompt = (raw: unknown): string => cleanPrompt(raw) ?? DEFAULT_PROMPT;
