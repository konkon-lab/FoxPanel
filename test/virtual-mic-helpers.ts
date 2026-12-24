// 虚拟麦克风测试共用的夹具：没有驱动的后端、内存里的共享内存，和按驱动的取数规则取采样的假驱动。
import type { InstallOutcome, MicBackend } from '../src/main/virtual-mic/backend.ts';
import { BITS, CHANNELS, HEADER_BYTES, MAGIC, type Memory, OFFSET, RING_SAMPLES, SAMPLE_RATE, SECTION_BYTES, VERSION } from '../src/main/virtual-mic/layout.ts';

// 没有驱动的后端：一支麦克风都没有，安装和卸载均按不提供该操作失败
export function noBackend(): MicBackend {
  const unsupported = (): Promise<InstallOutcome> => Promise.resolve({ kind: 'failed', step: 'unsupported', error: 'no driver is available', code: 0 });
  return {
    driver: null, readsCapture: false,
    name: () => '', scan: () => [], open: () => null, close: () => undefined, service: () => undefined, resetGain: () => false,
    install: unsupported, uninstall: unsupported,
  };
}

// 内存里的共享内存：close() 之后读写都抛出。bytes、view 是底下的字节，不受 close 影响
export class FakeMemory implements Memory {
  readonly bytes = new Uint8Array(SECTION_BYTES);
  readonly view = new DataView(this.bytes.buffer);
  readonly size = SECTION_BYTES;
  closed = false;
  u16(o: number): number {
    return this.mapped().getUint16(o, true);
  }
  u32(o: number): number {
    return this.mapped().getUint32(o, true);
  }
  u64(o: number): bigint {
    return this.mapped().getBigUint64(o, true);
  }
  setU32(o: number, v: number): void {
    this.mapped().setUint32(o, v, true);
  }
  setU64(o: number, v: bigint): void {
    this.mapped().setBigUint64(o, v, true);
  }
  put(o: number, data: Uint8Array): void {
    this.mapped();
    if (o < 0 || o + data.length > this.size) throw new RangeError('out of range');
    this.bytes.set(data, o);
  }
  close(): void {
    this.closed = true;
  }
  // 没关时给出底下的字节；关了之后抛出
  private mapped(): DataView {
    if (this.closed) throw new Error('shared memory is closed');
    return this.view;
  }
}

// 驱动一侧：读位置只按取到的采样前进，取满一次之后取不满算一次取空，录音开始时丢掉已写入的。
// 驱动有自己的映射：直接读写 mem 底下的字节，写入方关掉 mem 之后照常
export class FakeDriver {
  readonly mem = new FakeMemory();
  read: bigint;
  dry = 0;
  flowing = false;
  sequence = 0;
  capturing = true;
  packet = 480;   // 驱动一包的采样数，publish 时写进头部

  constructor(start = 0n) {
    const v = this.mem.view;
    v.setUint32(OFFSET.magic, MAGIC, true);
    v.setUint32(OFFSET.version, VERSION, true);
    v.setUint32(OFFSET.headerBytes, HEADER_BYTES, true);
    v.setUint32(OFFSET.ringSamples, RING_SAMPLES, true);
    v.setUint32(OFFSET.sampleRate, SAMPLE_RATE, true);
    v.setUint16(OFFSET.channels, CHANNELS, true);
    v.setUint16(OFFSET.bitsPerSample, BITS, true);
    v.setBigUint64(OFFSET.writeCount, start, true);
    this.read = start;
    this.publish();
  }

  // 写入方写到的累计采样数(头部的 writeCount)
  get written(): bigint {
    return this.mem.view.getBigUint64(OFFSET.writeCount, true);
  }

  publish(): void {
    const v = this.mem.view;
    v.setUint32(OFFSET.sequence, ++this.sequence, true);
    v.setUint32(OFFSET.capturing, this.capturing ? 1 : 0, true);
    v.setUint32(OFFSET.packetSamples, this.packet, true);
    v.setUint32(OFFSET.dryCount, this.dry, true);
    v.setBigUint64(OFFSET.readCount, this.read, true);
    v.setUint32(OFFSET.sequence, ++this.sequence, true);
  }

  // 取 count 个采样(不够的补静音)
  take(count: number): Int16Array {
    const out = new Int16Array(count);
    const pending = this.written - this.read;
    const available = pending >= 0n && pending <= BigInt(RING_SAMPLES) ? Number(pending) : 0;
    const taken = Math.min(count, available);
    for (let i = 0; i < taken; i++) {
      const at = Number((this.read + BigInt(i)) % BigInt(RING_SAMPLES));
      out[i] = this.mem.view.getInt16(HEADER_BYTES + at * 2, true);
    }
    this.read += BigInt(taken);
    if (taken === count) this.flowing = true;
    else if (this.flowing) {
      this.flowing = false;
      this.dry++;
    }
    this.publish();
    return out;
  }

  // 有程序开始录音：丢掉已写入的
  start(): void {
    this.read = this.written;
    this.flowing = false;
    this.capturing = true;
    this.publish();
  }

  stop(): void {
    this.capturing = false;
    this.publish();
  }
}
