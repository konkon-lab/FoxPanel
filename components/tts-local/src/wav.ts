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

// ITU-R BS.1770-4 的 K 加权：高架滤波和高通滤波两级二阶滤波，系数按采样率 RATE 由标准给出的频率、增益和品质因数算出
type Biquad = readonly [b0: number, b1: number, b2: number, a1: number, a2: number];

function shelf(): Biquad {
  const f0 = 1681.974450955533;     // 中心频率(Hz)
  const gain = 3.999843853973347;   // 高频的增益(dB)
  const q = 0.7071752369554196;
  const k = Math.tan(Math.PI * f0 / RATE);
  const vh = 10 ** (gain / 20);
  const vb = vh ** 0.4996667741545416;
  const a0 = 1 + k / q + k * k;
  return [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
}

function highPass(): Biquad {
  const f0 = 38.13547087602444;     // 截止频率(Hz)
  const q = 0.5003270373238773;
  const k = Math.tan(Math.PI * f0 / RATE);
  const a0 = 1 + k / q + k * k;
  return [1, -2, 1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
}

const K_WEIGHTING = [shelf(), highPass()];

// 经一级二阶滤波(直接 II 型转置)
function filtered(samples: Float32Array, [b0, b1, b2, a1, a2]: Biquad): Float32Array {
  const out = new Float32Array(samples.length);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i] ?? 0;
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

const BLOCK = RATE * 0.4;           // 门限块的长度：400 毫秒
const HOP = RATE * 0.1;             // 相邻门限块的间隔：100 毫秒(重叠 75%)
const ABSOLUTE_GATE = -70;          // 绝对门限(LUFS)
const RELATIVE_GATE = -10;          // 相对门限：低于未经相对门限的响度这么多(LU)的块不计
const OFFSET = -0.691;              // 均方值换算为 LUFS 时的常数(dB)

// 均方值 → LUFS
const lufsOf = (meanSquare: number): number => OFFSET + 10 * Math.log10(meanSquare);

// BS.1770-4 的积分响度(LUFS)：K 加权后按 400 毫秒的块取均方值，经绝对门限和相对门限，停顿不计。
// 不足一个块或没有块通过门限时为 null
export function loudness(samples: Float32Array): number | null {
  const weighted = K_WEIGHTING.reduce(filtered, samples);
  const blocks: number[] = [];
  for (let at = 0; at + BLOCK <= weighted.length; at += HOP) {
    let sum = 0;
    for (let i = at; i < at + BLOCK; i++) sum += (weighted[i] ?? 0) ** 2;
    blocks.push(sum / BLOCK);
  }
  const mean = (values: readonly number[]): number => values.reduce((s, v) => s + v, 0) / values.length;
  const loud = blocks.filter(z => z > 0 && lufsOf(z) > ABSOLUTE_GATE);
  if (!loud.length) return null;
  const gate = lufsOf(mean(loud)) + RELATIVE_GATE;
  const kept = loud.filter(z => lufsOf(z) > gate);
  return kept.length ? lufsOf(mean(kept)) : null;
}

// 将参考音频调整至统一的积分响度 TARGET，使据其合成的语音响度一致；放大后峰值不超过 PEAK。测不出响度时原样返回
export const TARGET = -22;          // 调到的响度(LUFS)
const PEAK = 0.95;
export function level(samples: Float32Array): Float32Array {
  const measured = loudness(samples);
  if (measured === null) return samples;
  const peak = samples.reduce((max, s) => Math.max(max, Math.abs(s)), 0);
  const gain = Math.min(10 ** ((TARGET - measured) / 20), PEAK / peak);
  return samples.map(s => s * gain);
}
