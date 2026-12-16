// DeepSeek 语音识别：一段录音整段上传，返回整段文字。语种由服务端根据音频识别，不支持实时输出文字。

import { isObject } from '../../_shared/util.ts';
import { ASR_SAMPLE_RATE } from '../../_shared/pcm.ts';
import { ASR_URL } from './account.ts';
import { wavFile } from '../../_shared/wav.ts';

const TIMEOUT_MS = 60000;         // 一次识别最多等这么久(毫秒)
export const ASR_MAX_SEC = 120;   // 接口接受的单段音频最大时长(秒)

// 响应体 → 文字和音频时长(毫秒)；格式不正确时抛出异常
export function parseRecognition(body: string): { text: string; durationMs: number } {
  let r: unknown;
  try {
    r = JSON.parse(body);
  } catch {
    r = null;
  }
  if (!isObject(r) || typeof r['text'] !== 'string') throw new Error(`识别响应格式不正确：${body.slice(0, 200)}`);
  const ms = r['duration_ms'];
  return { text: r['text'], durationMs: typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0 };
}

// 识别一段 16 kHz 单声道 16 位 PCM
export async function recognize(apiKey: string, pcm: Uint8Array): Promise<{ text: string; durationMs: number }> {
  const form = new FormData();
  form.append('file', new Blob([wavFile(pcm, ASR_SAMPLE_RATE)], { type: 'audio/wav' }), 'audio.wav');
  const res = await fetch(ASR_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`识别请求被拒绝 ${res.status}：${body.slice(0, 300)}`);
  return parseRecognition(body);
}
