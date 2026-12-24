// 经 OpenAI 兼容的对话接口翻译一段文字：发出请求，从响应里取译文和 Token 用量。请求体和费用由各翻译服务自己计算。

import { isObject } from './util.ts';

const TIMEOUT_MS = 10000;   // 一次翻译请求最多等这么久(毫秒)

export interface ChatTranslation {
  text: string;
  usage: Record<string, unknown>;   // 响应里的 usage，没有时为空对象；各项用 tokenCount 读取
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

// 响应里的错误说明：message，其次 code；都没有时为 null
function reasonOf(error: unknown): string | null {
  if (!isObject(error)) return null;
  const reason = [error['message'], error['code']].find(v => typeof v === 'string' && v !== '');
  return typeof reason === 'string' ? reason : null;
}

// 从响应体取译文(去掉首尾空白)和用量；无译文时抛出包含原因的 Error
export function parseTranslation(body: string): ChatTranslation {
  const r = parseJson(body);
  if (!isObject(r)) throw new Error(`翻译响应不是 JSON：${body.slice(0, 200)}`);
  const choices: unknown[] = Array.isArray(r['choices']) ? r['choices'] : [];
  const message = isObject(choices[0]) ? choices[0]['message'] : null;
  const content = isObject(message) ? message['content'] : null;
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) throw new Error(`翻译失败：${reasonOf(r['error']) ?? body.slice(0, 200)}`);
  return { text, usage: isObject(r['usage']) ? r['usage'] : {} };
}

// 用量里的一项 Token 数；缺失、不是数字、不大于 0 时为 0
export const tokenCount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

// 向 url 发出一次翻译请求，body 是请求体；被拒绝、超时、没有译文时抛出异常
export async function chatTranslate(url: string, apiKey: string, body: string): Promise<ChatTranslation> {
  const res = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`翻译请求被拒绝 ${res.status}：${text.slice(0, 300)}`);
  return parseTranslation(text);
}
