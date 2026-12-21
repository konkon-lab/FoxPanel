// 软件线：进程中的一块声音缓冲，按 layout.ts 的布局附带头部。续写(feed.ts)向其中写入，后端经 take 取走采样并送给设备，
// 即由后端充当驱动：读位置仅按取得的采样前进，取满过之后出现一次取不满，计为一次取空。读写均在同一线程，sequence 始终为 0。
// 头部的 capturing 始终为 1：线何时有程序录音，此处无法读取。

import { BITS, CHANNELS, HEADER_BYTES, MAGIC, type Memory, OFFSET, RING_SAMPLES, SAMPLE_BYTES, SAMPLE_RATE, SECTION_BYTES, VERSION } from './layout.ts';

export const PACKET_SAMPLES = SAMPLE_RATE / 100;   // 头部中写入的一包的采样数(10 毫秒)：续写据此计算读位置之后不修改的采样数

const RING_MASK = RING_SAMPLES - 1;   // 环形缓冲的采样数为 2 的幂，位置的低位即下标

export class SoftLine implements Memory {
  readonly size = SECTION_BYTES;
  private readonly bytes = new Uint8Array(SECTION_BYTES);
  private readonly view = new DataView(this.bytes.buffer);
  private flowing = false;   // 上一次已取满

  constructor() {
    const v = this.view;
    v.setUint32(OFFSET.magic, MAGIC, true);
    v.setUint32(OFFSET.version, VERSION, true);
    v.setUint32(OFFSET.headerBytes, HEADER_BYTES, true);
    v.setUint32(OFFSET.ringSamples, RING_SAMPLES, true);
    v.setUint32(OFFSET.sampleRate, SAMPLE_RATE, true);
    v.setUint16(OFFSET.channels, CHANNELS, true);
    v.setUint16(OFFSET.bitsPerSample, BITS, true);
    v.setUint32(OFFSET.capturing, 1, true);
    v.setUint32(OFFSET.packetSamples, PACKET_SAMPLES, true);
  }

  u16(offset: number): number {
    return this.view.getUint16(offset, true);
  }

  u32(offset: number): number {
    return this.view.getUint32(offset, true);
  }

  u64(offset: number): bigint {
    return this.view.getBigUint64(offset, true);
  }

  setU32(offset: number, value: number): void {
    this.view.setUint32(offset, value, true);
  }

  setU64(offset: number, value: bigint): void {
    this.view.setBigUint64(offset, value, true);
  }

  put(offset: number, data: Uint8Array): void {
    this.bytes.set(data, offset);
  }

  // 已写入、尚未取走的采样数
  get pending(): number {
    const ahead = this.u64(OFFSET.writeCount) - this.u64(OFFSET.readCount);
    return ahead >= 0n && ahead <= BigInt(RING_SAMPLES) ? Number(ahead) : 0;
  }

  // 取 count 个采样：按现有数量取出，不足部分补静音。读位置仅按取得的采样前进；曾取满而本次未取满时，取空的次数加一
  take(count: number): Int16Array {
    const out = new Int16Array(count);
    const read = this.u64(OFFSET.readCount);
    const taken = Math.min(count, this.pending);
    const start = Number(read & BigInt(RING_MASK));
    for (let i = 0; i < taken; i++) out[i] = this.view.getInt16(HEADER_BYTES + ((start + i) & RING_MASK) * SAMPLE_BYTES, true);
    this.view.setBigUint64(OFFSET.readCount, read + BigInt(taken), true);
    if (taken === count) this.flowing = true;
    else if (this.flowing) {
      this.flowing = false;
      this.view.setUint32(OFFSET.dryCount, this.u32(OFFSET.dryCount) + 1, true);
    }
    return out;
  }

  // 丢弃已写入、尚未取走的采样：读位置跳至写位置，此后取不满不计为取空
  skip(): void {
    this.view.setBigUint64(OFFSET.readCount, this.u64(OFFSET.writeCount), true);
    this.flowing = false;
  }
}
