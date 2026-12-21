// 一支虚拟麦克风的声音缓冲的布局：一页头部，其后紧接环形缓冲。写入方是续写(feed.ts)，另一方是取走采样的驱动。
// 头部 0–127 字节由驱动写、写入方只读；128–255 字节由写入方写；其后为保留字节。采样为 16 位有符号整数(小端)。

export const MAGIC = 0x4e494653;        // 头部开头的标记，按字节读是 "SFIN"
export const VERSION = 1;               // 布局的版本
export const HEADER_BYTES = 4096;       // 头部的字节数，环形缓冲从该偏移开始
export const RING_SAMPLES = 131072;     // 环形缓冲的采样数(约 2.7 秒)
export const SAMPLE_RATE = 48000;       // 采样率(Hz)
export const CHANNELS = 1;              // 声道数
export const BITS = 16;                 // 每个采样的位数
export const SAMPLE_BYTES = BITS / 8;   // 每个采样的字节数
export const SECTION_BYTES = HEADER_BYTES + RING_SAMPLES * SAMPLE_BYTES;   // 共享内存的总字节数

// 头部各字段的偏移(字节)
export const OFFSET = {
  magic: 0,             // u32
  version: 4,           // u32
  headerBytes: 8,       // u32
  ringSamples: 12,      // u32
  sampleRate: 16,       // u32
  channels: 20,         // u16
  bitsPerSample: 22,    // u16
  clockFrequency: 24,   // u64，性能计数器每秒的计数
  sequence: 32,         // u32，驱动修改以下几个字段时前后各加一，奇数表示正在修改
  capturing: 36,        // u32，有程序在录音时为 1
  packetSamples: 40,    // u32，录音时驱动一包的采样数
  dryCount: 44,         // u32，录音中缓冲被取空的次数(累计)
  readCount: 48,        // u64，驱动已取走的采样数(累计)
  readTime: 56,         // u64，驱动的时钟走到 readCount 的时刻(性能计数器的值)
  writeCount: 128,      // u64，写入方已写入的采样数(累计)，采样写入之后才更新
  writerPid: 136,       // u32，写入方的进程号，驱动不读
} as const;

// 按该布局读写的一块内存。偏移和长度超出范围时抛出 RangeError
export interface Memory {
  readonly size: number;                             // 字节数
  u16(offset: number): number;
  u32(offset: number): number;
  u64(offset: number): bigint;
  setU32(offset: number, value: number): void;
  setU64(offset: number, value: bigint): void;       // 一次写 8 个字节
  put(offset: number, data: Uint8Array): void;       // 把 data 复制到 offset 起的位置
}

// 头部中驱动写的固定字段不符时的原因；相符时为 null
export function headerProblem(mem: Memory): string | null {
  if (mem.size < SECTION_BYTES) return `shared memory is ${mem.size} bytes, expected at least ${SECTION_BYTES}`;
  const want: readonly [string, number, number][] = [
    ['magic', mem.u32(OFFSET.magic), MAGIC],
    ['version', mem.u32(OFFSET.version), VERSION],
    ['headerBytes', mem.u32(OFFSET.headerBytes), HEADER_BYTES],
    ['ringSamples', mem.u32(OFFSET.ringSamples), RING_SAMPLES],
    ['sampleRate', mem.u32(OFFSET.sampleRate), SAMPLE_RATE],
    ['channels', mem.u16(OFFSET.channels), CHANNELS],
    ['bitsPerSample', mem.u16(OFFSET.bitsPerSample), BITS],
  ];
  const bad = want.find(([, got, expected]) => got !== expected);
  return bad ? `header ${bad[0]} is ${bad[1]}, expected ${bad[2]}` : null;
}

// 驱动在头部发布的状态(同一时刻的一份)
export interface DriverState {
  capturing: boolean;      // 有程序在录音
  packetSamples: number;   // 驱动一包的采样数
  dryCount: number;        // 录音中缓冲被取空的次数(累计)
  readCount: bigint;       // 驱动已取走的采样数(累计)
  readTime: bigint;        // 驱动的时钟走到 readCount 的时刻(性能计数器的值)
}

// 读取驱动的状态：前后各读一次 sequence，两次相同且为偶数时，中间读到的才属于同一时刻；尝试 tries 次均未成功时为 null
export function readDriverState(mem: Memory, tries = 8): DriverState | null {
  for (let i = 0; i < tries; i++) {
    const before = mem.u32(OFFSET.sequence);
    if (before % 2 !== 0) continue;
    const state: DriverState = {
      capturing: mem.u32(OFFSET.capturing) !== 0,
      packetSamples: mem.u32(OFFSET.packetSamples),
      dryCount: mem.u32(OFFSET.dryCount),
      readCount: mem.u64(OFFSET.readCount),
      readTime: mem.u64(OFFSET.readTime),
    };
    if (mem.u32(OFFSET.sequence) === before) return state;
  }
  return null;
}
