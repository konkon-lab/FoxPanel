// DeepSeek 语音合成(整段方式)：一句文字 → 一段 WAV。接口返回 24 kHz 单声道 16 位 PCM，这里包成 WAV。

import { TTS_URL } from './account.ts';
import { wavFile } from '../../_shared/wav.ts';

const TIMEOUT_MS = 30000;        // 一次合成最多等这么久(毫秒)
const SAMPLE_RATE = 24000;       // 接口返回的 PCM 的采样率(Hz)
export const TTS_MAX_CHARS = 500;   // 一句最多合成这么多字

export interface TtsRequest {
  voice: string;   // 音色 id：stella / tide
  text: string;
}

export function ttsBody(req: TtsRequest): string {
  return JSON.stringify({ text: req.text, voice_id: req.voice, format: 'pcm' });
}

// 合成一句；被拒绝、没有音频、音频断在半个采样上(响应中途断了)时抛出原因
export async function synthesize(apiKey: string, req: TtsRequest): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(TTS_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: ttsBody(req),
  });
  if (!res.ok) throw new Error(`合成请求被拒绝 ${res.status}：${(await res.text()).slice(0, 300)}`);
  const pcm = new Uint8Array(await res.arrayBuffer());
  if (!pcm.byteLength) throw new Error('合成结果里没有音频');
  if (pcm.byteLength % 2) throw new Error('合成的音频不完整');
  return wavFile(pcm, SAMPLE_RATE);
}
