// 阿里云百炼 Qwen-MT 翻译(OpenAI 兼容接口)：一句文字 → 目标语言。源语言自动识别。

import { chatTranslate, tokenCount } from '../../_shared/chat-translate.ts';

export interface TranslateRequest {
  url: string;
  model: string;
  target: string;   // 目标语言的英文名，如 Japanese
  text: string;
}

// 请求体：仅含一条 user 消息，语种放在 translation_options
function translateBody(req: TranslateRequest): string {
  return JSON.stringify({
    model: req.model,
    messages: [{ role: 'user', content: req.text }],
    translation_options: { source_lang: 'auto', target_lang: req.target },
  });
}

// 返回译文和输入、输出 Token 数
export async function translate(apiKey: string, req: TranslateRequest): Promise<{ text: string; input: number; output: number }> {
  const { text, usage } = await chatTranslate(req.url, apiKey, translateBody(req));
  return { text, input: tokenCount(usage['prompt_tokens']), output: tokenCount(usage['completion_tokens']) };
}
