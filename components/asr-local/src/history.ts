// 最近送进来的音频：按「从开始算起的第几个采样」取一段。只留最近 capacity 个采样。

export class History {
  private readonly capacity: number;
  private readonly data: Float32Array;
  private total = 0;   // 送进来过的采样总数

  constructor(capacity: number) {
    this.capacity = capacity;
    this.data = new Float32Array(capacity);
  }

  push(samples: Float32Array): void {
    // 比容量还长的一段只留它的末尾
    const kept = samples.length > this.capacity ? samples.subarray(samples.length - this.capacity) : samples;
    const at = (this.total + samples.length - kept.length) % this.capacity;
    const head = Math.min(kept.length, this.capacity - at);
    this.data.set(kept.subarray(0, head), at);
    this.data.set(kept.subarray(head), 0);
    this.total += samples.length;
  }

  // 第 from 个到第 to 个(不含)采样；该区间未完整保留(开头已被覆盖或结尾尚未写入)时为 null
  slice(from: number, to: number): Float32Array | null {
    const oldest = Math.max(0, this.total - this.capacity);
    if (from < oldest || to > this.total || from >= to) return null;
    const out = new Float32Array(to - from);
    for (let i = 0; i < out.length; i++) out[i] = this.data[(from + i) % this.capacity] ?? 0;
    return out;
  }

  reset(): void {
    this.total = 0;
  }
}
