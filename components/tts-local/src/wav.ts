// 浮点采样与 WAV(16 位、单声道、24 kHz)的转换，多段采样的拼接，以及响度计算函数。

import { wavFile, wavPcm } from '../../_shared/wav.ts';
import { RATE } from './engine.ts';

// 浮点采样 → 一份 WAV
export function toWav(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const pcm = new Uint8Array(samples.length * 2);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round((samples[i] ?? 0) * 32767))), true);
  }
  return wavFile(pcm, RATE);
}

// toWav 写出的那种 WAV → 浮点采样；不是这种格式时抛出异常
export function fromWav(data: Uint8Array): Float32Array {
  const pcm = wavPcm(data, RATE);
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return Float32Array.from({ length: pcm.byteLength >> 1 }, (_, i) => view.getInt16(i * 2, true) / 32768);
}

// 几段采样接成一段
export function concat(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// 响度：均方根，没有采样时为 0
function rms(samples: Float32Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

// 是否有声：响度超过 QUIET 时视为有声
const QUIET = 0.003;
export const audible = (samples: Float32Array): boolean => rms(samples) > QUIET;

// 将参考音频调整至统一响度，使据其合成的语音响度一致。仅统计有声片段，不计停顿；放大后峰值不超过 PEAK
const LOUD = 0.1;              // 调到的响度(-20 dBFS)
const PEAK = 0.95;
const FRAME = RATE / 50;       // 一小段 20 毫秒
const VOICED = 0.05;           // 响度超过整段峰值的此比例时视为有声片段
export function level(samples: Float32Array): Float32Array {
  const peak = samples.reduce((max, s) => Math.max(max, Math.abs(s)), 0);
  const voiced: number[] = [];
  for (let at = 0; at < samples.length; at += FRAME) {
    const loud = rms(samples.subarray(at, at + FRAME));
    if (loud > peak * VOICED) voiced.push(loud * loud);
  }
  if (!voiced.length) return samples;
  const gain = Math.min(LOUD / Math.sqrt(voiced.reduce((sum, v) => sum + v, 0) / voiced.length), PEAK / peak);
  return samples.map(s => s * gain);
}
