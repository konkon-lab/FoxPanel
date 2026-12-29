// 麦克风的音量和没有声音的计时：从送给识别服务的音频帧算出，只算数，不访问总线和通道。

import type { DictationEnding } from '@konkon-lab/foxpanel-sdk';

// 自动结束的选项(设置 autoStop)，与清单里的选项相同：off = 不自动结束，其余为没有声音的秒数
export const AUTO_STOPS = ['off', '3', '5', '10'] as const;
export type AutoStop = typeof AUTO_STOPS[number];

// 选项对应的毫秒数；不自动结束时为 null
export const autoStopMs = (choice: AutoStop): number | null => (choice === 'off' ? null : Number(choice) * 1000);

const FLOOR_DB = -55;   // 音量 0 对应的响度(dBFS)
const FULL_DB = -10;    // 音量 1 对应的响度(dBFS)
const SOUND_DB = -42;   // 响度高于此值的一帧算有声音(dBFS)

// 音量高于此值的一帧算有声音
export const SOUND_LEVEL = (SOUND_DB - FLOOR_DB) / (FULL_DB - FLOOR_DB);

// 一帧 16 位小端 PCM 的音量：均方根换成分贝，再线性映射到 0–1；没有采样时为 0
export function levelOf(pcm: Uint8Array): number {
  const samples = Math.floor(pcm.byteLength / 2);
  if (!samples) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const s = view.getInt16(i * 2, true) / 0x8000;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples);
  if (!rms) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (FULL_DB - FLOOR_DB)));
}

// 没有声音的计时：连续没有声音满 limitMs 时结束，满一半起给出倒计时；有声音的一帧使计时归零
export class Quiet {
  private ms = 0;   // 连续没有声音的时长
  private readonly limitMs: number;

  constructor(limitMs: number) {
    this.limitMs = limitMs;
  }

  // 送来一帧：level 是它的音量，frameMs 是它的时长。返回是否已满 limitMs
  frame(level: number, frameMs: number): boolean {
    this.ms = level > SOUND_LEVEL ? 0 : this.ms + frameMs;
    return this.ms >= this.limitMs;
  }

  // 倒计时：没有声音不足一半时为 null
  get ending(): DictationEnding | null {
    const span = this.limitMs / 2;
    return this.ms >= span ? { left: Math.max(0, this.limitMs - this.ms), span } : null;
  }
}
