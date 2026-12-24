// 测试用的共享内存：ArrayBuffer 上的 Memory(src/shared/xr-channel.ts)，不加载原生库。
import type { Memory } from '../src/shared/xr-channel.ts';

export class BufferMemory implements Memory {
  readonly bytes: Uint8Array;
  private readonly view: DataView;

  constructor(size: number) {
    this.bytes = new Uint8Array(size);
    this.view = new DataView(this.bytes.buffer);
  }

  get size(): number { return this.bytes.length; }
  u32(offset: number): number { return this.view.getUint32(offset, true); }
  setU32(offset: number, value: number): void { this.view.setUint32(offset, value >>> 0, true); }
  read(offset: number, into: Uint8Array, length: number): void { into.set(this.bytes.subarray(offset, offset + length)); }
  write(offset: number, data: Uint8Array): void { this.bytes.set(data, offset); }
}
