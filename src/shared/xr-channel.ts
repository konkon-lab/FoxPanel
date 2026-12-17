// VR 运行时和一个组件进程之间的一段共享内存：布局、单槽 seqlock、单生产者单消费者环形队列、大图区的多槽租约、心跳。
// 两侧都按这里的偏移读写；内存本身经 Memory 接口访问(原生实现在 xr-memory.ts，测试用 ArrayBuffer 的实现)。
// 序号、指针这类 32 位字只用 u32 / setU32 读写，数据只用 read / write(ucrt 的 memcpy)。x64 上写不和写乱序、读不和读乱序，
// 每次原生调用对编译器不透明，所以单槽 seqlock 和环形队列不需要屏障；只有大图区的租约交接要全屏障(fence)。

export interface Memory {
  readonly size: number;
  u32(offset: number): number;
  setU32(offset: number, value: number): void;
  read(offset: number, into: Uint8Array, length: number): void;   // 从 offset 拷 length 字节到 into 的开头
  write(offset: number, data: Uint8Array): void;
  fence(): void;                                                  // 全屏障
}

const LINE = 64;                       // 一个缓存行；各个序号、指针各占一行

export const MAGIC = 0x46585231;       // 段头的标记 'FXR1'
export const SNAPSHOT_MAX = 64 * 1024;   // 一帧快照最多这么多字节
export const DESIRED_MAX = 64 * 1024;    // 一份期望状态最多这么多字节
export const EVENTS_BYTES = 256 * 1024;  // 事件和结果队列的大小
export const COMMANDS_BYTES = 1024 * 1024;   // 一次性指令队列的大小(图像也走它)
export const EYE_SLOTS = 3;             // 大图区的槽数：一个消费者 + 2
export const EYE_SLOT_BYTES = 24 * 1024 * 1024;   // 每槽最多这么多字节的像素
const RECORD_HEAD = 4;                 // 队列里每条记录前的长度
const WRAP = 0xffffffff;               // 队列里「从头接着读」的标记

// 段里各区的偏移
export interface Layout {
  size: number;
  header: number;        // 标记、版本、段大小、有没有大图区
  heartbeat: number;     // 组件写的心跳(毫秒，组件自己的时钟)
  snapshot: number;      // 序号行 + 长度 + 数据
  desired: number;
  events: number;        // 写指针行 + 读指针行 + 数据
  commands: number;
  eye: number;           // 占用行 + 最新槽行 + 槽；没有大图区时为 -1
}

const align = (n: number): number => Math.ceil(n / LINE) * LINE;

// 段的布局；eyes 为真时带大图区
export function layout(eyes: boolean): Layout {
  let at = 0;
  const take = (bytes: number): number => {
    const start = at;
    at += align(bytes);
    return start;
  };
  const header = take(LINE);
  const heartbeat = take(LINE);
  const snapshot = take(LINE + 4 + SNAPSHOT_MAX);
  const desired = take(LINE + 4 + DESIRED_MAX);
  const events = take(2 * LINE + EVENTS_BYTES);
  const commands = take(2 * LINE + COMMANDS_BYTES);
  const eye = eyes ? take(2 * LINE + EYE_SLOTS * (LINE + EYE_SLOT_BYTES)) : -1;
  return { size: at, header, heartbeat, snapshot, desired, events, commands, eye };
}

// 写段头(运行时建段时)
export function writeHeader(mem: Memory, at: Layout): void {
  mem.setU32(at.header, MAGIC);
  mem.setU32(at.header + 4, 1);
  mem.setU32(at.header + 8, at.size);
  mem.setU32(at.header + 12, at.eye >= 0 ? 1 : 0);
}

// 核对段头(组件打开段时)；不对时抛出
export function checkHeader(mem: Memory, eyes: boolean): Layout {
  const at = layout(eyes);
  if (mem.size < at.size || mem.u32(at.header) !== MAGIC || mem.u32(at.header + 8) !== at.size || (mem.u32(at.header + 12) === 1) !== eyes) {
    throw new Error('VR 通道的共享内存段不对');
  }
  return at;
}

// ---------- 单槽 seqlock ----------

// 一个单槽：base 处是序号行，接着是长度和数据
export class Slot {
  private readonly mem: Memory;
  private readonly base: number;
  private readonly max: number;
  private seq = 0;                     // 写方：上一次写完的序号(偶数)
  private readonly head = new Uint8Array(4);

  constructor(mem: Memory, base: number, max: number) {
    this.mem = mem;
    this.base = base;
    this.max = max;
    this.seq = mem.u32(base);
  }

  // 写一份(写方独占)：奇数序号 → 长度和数据 → 偶数序号；超过上限时抛出
  put(data: Uint8Array): void {
    if (data.length > this.max) throw new Error(`一份数据 ${data.length} 字节，超过上限 ${this.max}`);
    const odd = (this.seq + 1) >>> 0;
    this.mem.setU32(this.base, odd);
    new DataView(this.head.buffer).setUint32(0, data.length, true);
    this.mem.write(this.base + LINE, this.head);
    this.mem.write(this.base + LINE + 4, data);
    this.seq = (odd + 1) >>> 0;
    this.mem.setU32(this.base, this.seq);
  }

  // 读最新的一份到 buf(长度不够时换大的)：返回 [序号, 数据]；正在写、读的时候被改了、还没写过时为 null
  take(buf: { bytes: Uint8Array }): { seq: number; data: Uint8Array } | null {
    const s1 = this.mem.u32(this.base);
    if (s1 === 0 || (s1 & 1) === 1) return null;
    this.mem.read(this.base + LINE, this.head, 4);
    const length = new DataView(this.head.buffer).getUint32(0, true);
    if (length > this.max) return null;
    if (buf.bytes.length < length) buf.bytes = new Uint8Array(Math.max(length, buf.bytes.length * 2));
    this.mem.read(this.base + LINE + 4, buf.bytes, length);
    if (this.mem.u32(this.base) !== s1) return null;
    return { seq: s1, data: buf.bytes.subarray(0, length) };
  }

  // 现在的序号(读方判断有没有新的一份)
  get current(): number {
    return this.mem.u32(this.base);
  }
}

// ---------- 环形队列 ----------

// 单生产者单消费者环形队列：base 处是写指针行、读指针行，接着是 bytes 字节的数据。指针是只增的字节数(按 2³² 回绕)
export class Ring {
  private readonly mem: Memory;
  private readonly base: number;
  private readonly bytes: number;
  private readonly data: number;
  private readonly word = new Uint8Array(4);

  constructor(mem: Memory, base: number, bytes: number) {
    this.mem = mem;
    this.base = base;
    this.bytes = bytes;
    this.data = base + 2 * LINE;
  }

  private get head(): number { return this.mem.u32(this.base); }
  private get tail(): number { return this.mem.u32(this.base + LINE); }

  // 写一条(写方独占)；放不下时返回 false，不写
  push(record: Uint8Array): boolean {
    const need = align8(RECORD_HEAD + record.length);
    if (need > this.bytes / 2) return false;
    let head = this.head;
    const used = (head - this.tail) >>> 0;
    let pos = head % this.bytes;
    const room = this.bytes - pos;
    let extra = 0;
    if (room < need) extra = room;                                       // 尾部放不下：标记从头接着读，记录写在开头
    if (used + extra + need > this.bytes) return false;
    if (extra) {
      if (room >= RECORD_HEAD) this.mem.write(this.data + pos, u32le(this.word, WRAP));
      head = (head + extra) >>> 0;
      pos = 0;
    }
    this.mem.write(this.data + pos, u32le(this.word, record.length));
    this.mem.write(this.data + pos + RECORD_HEAD, record);
    this.mem.setU32(this.base, (head + need) >>> 0);
    return true;
  }

  // 读出全部记录(读方独占)，每条交给 fn(数据只在回调期间有效)；返回读了几条。记录长度不合理时丢掉其余的并返回 -1
  drain(buf: { bytes: Uint8Array }, fn: (record: Uint8Array) => void): number {
    const head = this.head;
    let tail = this.tail;
    let n = 0;
    while (tail !== head) {
      const pos = tail % this.bytes;
      const room = this.bytes - pos;
      let length = WRAP;
      if (room >= RECORD_HEAD) {
        this.mem.read(this.data + pos, this.word, 4);
        length = readU32(this.word);
      }
      if (length === WRAP) {
        tail = (tail + room) >>> 0;
        continue;
      }
      const need = align8(RECORD_HEAD + length);
      if (need > room || length > this.bytes) {
        this.mem.setU32(this.base + LINE, head);
        return -1;
      }
      if (buf.bytes.length < length) buf.bytes = new Uint8Array(Math.max(length, buf.bytes.length * 2));
      this.mem.read(this.data + pos + RECORD_HEAD, buf.bytes, length);
      tail = (tail + need) >>> 0;
      this.mem.setU32(this.base + LINE, tail);
      fn(buf.bytes.subarray(0, length));
      n++;
    }
    return n;
  }

  // 有没有没读的
  get pending(): boolean {
    return this.head !== this.tail;
  }
}

const align8 = (n: number): number => Math.ceil(n / 8) * 8;
function u32le(word: Uint8Array, value: number): Uint8Array {
  new DataView(word.buffer, word.byteOffset, 4).setUint32(0, value >>> 0, true);
  return word;
}
const readU32 = (word: Uint8Array): number => new DataView(word.buffer, word.byteOffset, 4).getUint32(0, true);

// ---------- 心跳 ----------

// 组件写：自己的时钟走过的毫秒数(取整、按 2³² 回绕)
export function beat(mem: Memory, at: Layout, ms: number): void {
  mem.setU32(at.heartbeat, Math.floor(ms) >>> 0);
}

// 运行时读：上次读到的值和这次不同就算活着
export function heartbeatOf(mem: Memory, at: Layout): number {
  return mem.u32(at.heartbeat);
}

// ---------- 大图区 ----------

// 大图区：占用行(消费者写：开头是占着的槽号 + 1，0 = 没占；其后每槽一个字，是这一槽里消费者读完或不要了的那一份的序号)、
// 最新行(生产者写，最新发布的槽号 + 1)；每槽前一行是槽的序号和像素的字节数。
// 生产者不写被占用的槽、最新发布的槽和消费者还没读完的槽；都不能写时等消费者读完
export class EyeArea {
  private readonly mem: Memory;
  private readonly base: number;
  private seq = 0;                     // 生产者：上一次发布的序号

  constructor(mem: Memory, at: Layout) {
    if (at.eye < 0) throw new Error('这一段没有大图区');
    this.mem = mem;
    this.base = at.eye;
  }

  private slotAt(slot: number): number {
    return this.base + 2 * LINE + slot * (LINE + EYE_SLOT_BYTES);
  }

  // 消费者读完或不要了的一槽的序号所在的字
  private doneAt(slot: number): number {
    return this.base + 4 + 4 * slot;
  }

  // 生产者：挑一个能写的槽(不是被占用的、不是最新发布的、里面那一份没写过或消费者已经读完)；没有时为 -1
  private free(): number {
    const claimed = this.mem.u32(this.base) - 1;
    const latest = this.mem.u32(this.base + LINE) - 1;
    for (let slot = 0; slot < EYE_SLOTS; slot++) {
      if (slot === claimed || slot === latest) continue;
      const seq = this.mem.u32(this.slotAt(slot));
      if (seq === 0 || this.mem.u32(this.doneAt(slot)) === seq) return slot;
    }
    return -1;
  }

  // 生产者：现在有能写的槽
  ready(): boolean {
    this.mem.fence();
    return this.free() >= 0;
  }

  // 生产者：写一张图并发布，返回槽号和序号；像素超过一槽、没有能写的槽时返回 null。write 把像素写到给的偏移处(可以直接 memcpy 进段)
  publish(bytes: number, write: (offset: number) => void): { slot: number; seq: number } | null {
    if (bytes > EYE_SLOT_BYTES) return null;
    this.mem.fence();
    const slot = this.free();
    if (slot < 0) return null;
    const at = this.slotAt(slot);
    this.seq = (this.seq + 1) >>> 0 || 1;
    this.mem.setU32(at, 0);
    write(at + LINE);
    this.mem.fence();
    this.mem.setU32(at + 4, bytes);
    this.mem.setU32(at, this.seq);
    this.mem.setU32(this.base + LINE, slot + 1);
    this.mem.fence();
    return { slot, seq: this.seq };
  }

  // 消费者：占住 slot 并核对它的序号是 seq，拷出像素后记下读完、放开；槽已被改写(序号对不上)时为 null
  read(slot: number, seq: number, into: Uint8Array): Uint8Array | null {
    if (slot < 0 || slot >= EYE_SLOTS) return null;
    const at = this.slotAt(slot);
    this.mem.setU32(this.base, slot + 1);
    this.mem.fence();
    try {
      if (this.mem.u32(at) !== seq) return null;
      const bytes = this.mem.u32(at + 4);
      if (bytes > EYE_SLOT_BYTES || bytes > into.length) {
        this.mem.setU32(this.doneAt(slot), seq);
        return null;
      }
      this.mem.read(at + LINE, into, bytes);
      this.mem.fence();
      if (this.mem.u32(at) !== seq) return null;
      this.mem.setU32(this.doneAt(slot), seq);
      return into.subarray(0, bytes);
    } finally {
      this.mem.setU32(this.base, 0);
    }
  }

  // 消费者：不要 slot 里序号为 seq 的那一份(没人等它的结果)，生产者可以再写这一槽
  skip(slot: number, seq: number): void {
    if (slot < 0 || slot >= EYE_SLOTS) return;
    this.mem.setU32(this.doneAt(slot), seq);
    this.mem.fence();
  }
}

// ---------- 测试和不碰原生库的实现 ----------

// ArrayBuffer 上的 Memory(测试、同进程里的假通道)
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
  fence(): void { /* 单线程里不需要 */ }
}
