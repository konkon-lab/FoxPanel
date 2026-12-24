// 向一支麦克风的共享内存续写声音，一支麦克风一个 Feed。仅读写 Memory，不调用系统；时刻由调用方提供(单调时钟，毫秒)。
// - 每个使用方(送声音的组件)有自己的写位置，其各段在自己的时间线上依次相接；不同使用方的声音相加，截断到 16 位。
// - 写到领先驱动读位置 AHEAD_SAMPLES 为止。已写出、驱动尚未取走的部分在本地按使用方各保留一份(原样的采样、淡入和淡出的系数)，
//   写位置落后于共享写位置的使用方把采样加入已写的范围。读位置之后 GUARD_SAMPLES(驱动 3 包更长时按 3 包)以内已写的采样
//   驱动随时可能取走，不修改；其后为可修改的范围(其开头只向后移动)。使用方未写过、或写位置落到可修改的范围之前时，从可修改的范围开头
//   再过 PREROLL_SAMPLES 处淡入另起一条，该处之前为静音：按实时送的使用方由此领先该数量，下一块稍晚到达时上一块末尾的淡出
//   仍在可修改的范围内，直接相接。
// - 每段开头淡入、结尾淡出各 FADE_SAMPLES。一个使用方写出的末尾始终是淡出的：同一段接着写、该段淡出仍在可修改的范围内时移除淡出直接相接；
//   淡出已有一部分不可修改时待其播放完毕，同样从可修改的范围开头再过 PREROLL_SAMPLES 处淡入另起一节，重新领先该数量(写位置到该处之间
//   本地写成静音，这一条不断开)；不同的段淡出之后淡入接着播放。未送完的一段排队的采样写完后 DRY_LIMIT_MS 内无新采样，按已送完处理。
// - 取消一段时立即修改共享内存：未写出过的移除；已写出的从可修改的范围开头淡出后截断(截断处不早于这一条的开头)，该使用方后面的段
//   接在截断处重新写，写位置随之降回(不低于可修改的范围开头 + FADE_SAMPLES)；其他使用方排队的仍等待续写。
// - 无程序录制该麦克风、或未连接共享内存时，排队的声音丢弃，写出过的均作废(录音开始时驱动丢弃此前写入的)。

import { type DriverState, HEADER_BYTES, type Memory, OFFSET, readDriverState, RING_SAMPLES, SAMPLE_BYTES, SAMPLE_RATE } from './layout.ts';

export const AHEAD_SAMPLES = SAMPLE_RATE / 4;           // 写入领先驱动读位置的采样数上限(250 毫秒)
export const FADE_SAMPLES = SAMPLE_RATE / 200;          // 淡入、淡出各自的采样数(5 毫秒)
export const GUARD_SAMPLES = (SAMPLE_RATE * 3) / 100;   // 读位置之后这一数量的采样内，已写入的不修改(30 毫秒)；驱动 3 包更长时按 3 包
export const PREROLL_SAMPLES = SAMPLE_RATE / 25;        // 另起一条或一节时从可修改的范围开头再空出的采样数(40 毫秒)；按实时送的各块晚到约 25 毫秒以内仍能直接相接
export const OWNER_MAX_SAMPLES = SAMPLE_RATE * 120;     // 一个使用方排队的未写出采样数的上限(2 分钟)
export const OWNER_MAX_CLIPS = 256;                     // 一个使用方同时存在的段数的上限(含已写完尚未播放完的)
export const DRY_LIMIT_MS = 30_000;                     // 未送完的一段排队的采样写完后超过该时长无新采样，按已送完处理(毫秒)

// audio 的结果：已接受 / 无此段(未开始过或已不存在) / 该段已取消、尚在淡出 / 该段已送完 / 该使用方排队的采样将超过上限
export type AudioResult = 'ok' | 'unknown' | 'cancelled' | 'ended' | 'full';

// 一次续写的结果
export interface PumpResult {
  wrote: number;        // 本次从各段取出写入共享内存的采样数(各使用方分别计)
  dropped: number;      // 本次因无程序在录、或未连接共享内存而丢弃的排队采样数
  late: boolean;        // 有使用方上次写时仍有应写的采样写不下(已达领先量)，其后驱动取空过：续写未赶上
}

const WRITER_END = 256;               // 头部中写入方的字段到该偏移为止(writeCount 之后是进程号和保留字节)
const RING_MASK = RING_SAMPLES - 1;   // 环形缓冲的采样数是 2 的幂，位置的低位即下标
const LOCAL_SAMPLES = 16384;          // 本地保留的一圈的采样数：2 的幂，大于 AHEAD_SAMPLES
const LOCAL_MASK = LOCAL_SAMPLES - 1;
const FULL_IN = FADE_SAMPLES;         // 淡入系数存为 1 … FADE_SAMPLES(除以 FADE_SAMPLES)，该值表示不淡入
const FULL_OUT = FADE_SAMPLES + 1;    // 淡出系数存为 1 … FADE_SAMPLES + 1(除以 FADE_SAMPLES + 1)，该值表示不淡出

// 下文的「位置」均为相对 Feed.origin 的累计采样数

// 一段声音
interface Clip {
  readonly id: number;
  chunks: Int16Array[];     // 尚未写出的采样，按先后排列
  offset: number;           // chunks[0] 中已写出的采样数
  queued: number;           // 尚未写出的采样数
  ended: boolean;           // 已送完(end、取消或过久无新采样)
  cancelled: boolean;       // 已取消
  cut: boolean;             // 已取消，写出的部分尚未从共享内存中移除
  first: number | null;     // 写出的第一个采样的位置；未写出过时为 null
  last: number;             // 写出的最后一个采样之后的位置
  dryFrom: number | null;   // 作为使用方正在写的一段、无排队采样的起始时刻(毫秒)；否则为 null
}

// 一个使用方：其各段，及其在共享内存中连续写出的一条(本地按位置保留原样的采样和淡入、淡出的系数；同一段另起一节时
// 中间的静音也包含在内)
interface Lane {
  clips: Clip[];                // 按 begin 的先后
  from: number;                 // 这一条的开头位置
  cursor: number | null;        // 这一条的末尾，下一个采样写到此处；未写过、或写出的均已作废时为 null
  seg: number;                  // 末尾这一节(从一次淡入起连续写出的采样)的开头位置
  tail: Clip | null;            // 这一条末尾的采样所属的段，该段接着写时可直接相接
  blocked: boolean;             // 上次写该使用方时仍有排队的采样写不下(已达 target)
  readonly raw: Int16Array;     // 位置 p 的原样采样在下标 p & LOCAL_MASK，以下两项相同
  readonly fin: Uint16Array;    // 淡入系数
  readonly fout: Uint16Array;   // 淡出系数
}

// 按驱动此刻的读位置算出的几个位置
interface Marks {
  safe: number;     // 已写的采样自此处起方可修改；新写的均从此处或其后开始
  target: number;   // 写到此处为止
}

// 需重新混音并写入共享内存的位置 [lo, hi)
interface Span {
  lo: number;
  hi: number;
}

const clamp16 = (v: number): number => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);

// 一个 Int16Array 中的一段，视为字节
const bytesOf = (a: Int16Array, from: number, count: number): Uint8Array =>
  new Uint8Array(a.buffer, a.byteOffset + from * SAMPLE_BYTES, count * SAMPLE_BYTES);

// 已送完，排队的也均已写出
const done = (c: Clip): boolean => c.ended && c.queued === 0;

// 使用方正在写的一段：第一个尚未写完的
const current = (lane: Lane): Clip | undefined => lane.clips.find(c => !done(c));

const queuedOf = (lane: Lane): number => lane.clips.reduce((sum, c) => sum + c.queued, 0);

const emptySpan = (): Span => ({ lo: Infinity, hi: -Infinity });

function widen(span: Span, from: number, to: number): void {
  if (to <= from) return;
  span.lo = Math.min(span.lo, from);
  span.hi = Math.max(span.hi, to);
}

function newLane(): Lane {
  return {
    clips: [], from: 0, cursor: null, seg: 0, tail: null, blocked: false,
    raw: new Int16Array(LOCAL_SAMPLES), fin: new Uint16Array(LOCAL_SAMPLES), fout: new Uint16Array(LOCAL_SAMPLES),
  };
}

// 丢弃一段尚未写出的采样；返回丢弃的个数
function clear(clip: Clip): number {
  const n = clip.queued;
  clip.chunks = [];
  clip.offset = 0;
  clip.queued = 0;
  return n;
}

// 取消一段：排队的丢弃；写出过的记录为需从共享内存中移除
function stop(clip: Clip): void {
  clear(clip);
  clip.ended = true;
  clip.cancelled = true;
  clip.dryFrom = null;
  clip.cut = clip.first !== null;
}

// 位置 [from, to) 的淡出系数降到以 to 为终点的斜坡(已更低的保持不变)
function fadeOut(lane: Lane, from: number, to: number): void {
  for (let p = from; p < to; p++) {
    const i = p & LOCAL_MASK;
    lane.fout[i] = Math.min(lane.fout[i] ?? FULL_OUT, to - p);
  }
}

// 位置 [from, to) 写成静音：该使用方在此处不出声
function hush(lane: Lane, from: number, to: number): void {
  for (let p = from; p < to; p++) {
    const i = p & LOCAL_MASK;
    lane.raw[i] = 0;
    lane.fin[i] = FULL_IN;
    lane.fout[i] = FULL_OUT;
  }
}

// 一个使用方在位置 p 的采样，乘以淡入、淡出系数中较小的一个
function valueAt(lane: Lane, p: number): number {
  const i = p & LOCAL_MASK;
  const v = lane.raw[i] ?? 0;
  const fin = lane.fin[i] ?? FULL_IN;
  const fout = lane.fout[i] ?? FULL_OUT;
  return fin >= FULL_IN && fout >= FULL_OUT ? v : Math.round(v * Math.min(fin / FULL_IN, fout / FULL_OUT));
}

// 一段已写出的采样放回其排队采样的开头，视为未写出过。仅用于截断处之后的段：其写出的均在 safe 之后、仍在本地一圈内，
// 是未另起过的一节，中间无静音
function requeue(lane: Lane, clip: Clip): void {
  const first = clip.first;
  if (first === null) return;
  const back = new Int16Array(clip.last - first);
  for (let k = 0; k < back.length; k++) back[k] = lane.raw[(first + k) & LOCAL_MASK] ?? 0;
  const rest = clip.chunks[0];
  if (rest && clip.offset > 0) clip.chunks[0] = rest.subarray(clip.offset);
  clip.chunks.unshift(back);
  clip.offset = 0;
  clip.queued += back.length;
  clip.first = null;
  clip.last = 0;
  clip.dryFrom = null;
}

export class Feed {
  private readonly lanes = new Map<string, Lane>();          // 使用方 → 其对应的一条
  private readonly scratch = new Int16Array(LOCAL_SAMPLES);   // 混音后的采样，写入共享内存之前存放于此
  private mem: Memory | null = null;
  private origin = 0n;         // 位置 0 对应的累计采样数
  private originIndex = 0;     // 位置 0 在环形缓冲里的下标
  private head = 0;            // 写出的最远位置；头部的 writeCount 是 origin + head
  private stored = 0;          // 最近一次写入头部的 head
  private floor = 0;           // 用过的最靠后的 safe：可修改的范围的开头不回退(驱动一包变小时也一样)，位置 0 之前不是本 Feed 写的
  private dry = -1;            // 上次写时读到的驱动取空次数；尚未读过时为 -1
  private missed = false;      // 取消时发现续写未赶上，留待下次续写报告
  private recorded = false;    // 上次续写时读到的「有程序在录」

  // 连接或断开共享内存，写出过的均作废。连接时从头部的 writeCount 接着写，写入方的其余字段写入进程号、保留字节清零
  attach(mem: Memory | null, pid: number): void {
    this.mem = mem;
    this.dry = -1;
    this.missed = false;
    this.recorded = false;
    this.unplace();
    if (!mem) return;
    this.rebase(mem.u64(OFFSET.writeCount));
    mem.put(OFFSET.writerPid, new Uint8Array(WRITER_END - OFFSET.writerPid));
    mem.setU32(OFFSET.writerPid, pid >>> 0);
  }

  // 已连接共享内存
  get attached(): boolean {
    return this.mem !== null;
  }

  // 有程序在录这支麦克风(截至上次续写)；未连接时为 false
  get capturing(): boolean {
    return this.recorded;
  }

  // 仍有使用方存在段(含已写完尚未播放完的、已取消正在淡出的)
  get busy(): boolean {
    return this.lanes.size > 0;
  }

  // 该使用方的该段仍存在：未播放完、未被移除
  has(owner: string, id: number): boolean {
    return this.lanes.get(owner)?.clips.some(c => c.id === id) ?? false;
  }

  // 开始一段，排在该使用方的各段之后；该编号在该使用方中仍有段、或其段数已达上限时返回 false
  begin(owner: string, id: number, now: number): boolean {
    const found = this.lanes.get(owner);
    if (found && (found.clips.length >= OWNER_MAX_CLIPS || found.clips.some(c => c.id === id))) return false;
    const lane = found ?? newLane();
    lane.clips.push({
      id, chunks: [], offset: 0, queued: 0, ended: false, cancelled: false, cut: false, first: null, last: 0,
      dryFrom: current(lane) ? null : now,
    });
    this.lanes.set(owner, lane);
    return true;
  }

  // 该段的下一块采样；空的一块仅返回该段的情况
  audio(owner: string, id: number, pcm: Int16Array, _now: number): AudioResult {
    const lane = this.lanes.get(owner);
    const clip = lane?.clips.find(c => c.id === id);
    if (!lane || !clip) return 'unknown';
    if (clip.cancelled) return 'cancelled';
    if (clip.ended) return 'ended';
    if (pcm.length === 0) return 'ok';
    if (queuedOf(lane) + pcm.length > OWNER_MAX_SAMPLES) return 'full';
    clip.chunks.push(pcm);
    clip.queued += pcm.length;
    clip.dryFrom = null;
    return 'ok';
  }

  // 该段已送完，播放至结束；无此段或已送完时返回 false
  end(owner: string, id: number): boolean {
    const lane = this.lanes.get(owner);
    const clip = lane?.clips.find(c => c.id === id);
    if (!lane || !clip || clip.ended) return false;
    clip.ended = true;
    clip.dryFrom = null;
    this.prune(owner, lane);
    return true;
  }

  // 取消该段：未写出过的移除；已写出的立即从共享内存中移除(见 cutLane)，该使用方后面的段立即接着写入；
  // 未连接、无法读取驱动的状态或无程序在录时留待下次续写。无此段或已取消过时返回 false
  cancel(owner: string, id: number): boolean {
    const lane = this.lanes.get(owner);
    const clip = lane?.clips.find(c => c.id === id);
    if (!lane || !clip || clip.cancelled) return false;
    stop(clip);
    this.prune(owner, lane);
    this.settle(owner);
    return true;
  }

  // 取消一个使用方的全部段，同 cancel
  forget(owner: string): void {
    const lane = this.lanes.get(owner);
    if (!lane) return;
    for (const clip of lane.clips) if (!clip.cancelled) stop(clip);
    this.prune(owner, lane);
    this.settle(owner);
  }

  // 续写一次：各使用方排队的采样写到领先驱动读位置 AHEAD_SAMPLES 为止，播放完的段移除。
  // 头部正被驱动修改、本次未读到同一时刻的状态时不做任何处理，「有程序在录」沿用上一次的值
  pump(now: number): PumpResult {
    this.expire(now);
    const mem = this.mem;
    if (!mem) return { wrote: 0, dropped: this.dropAll(now), late: false };
    const state = readDriverState(mem);
    if (!state) return { wrote: 0, dropped: 0, late: false };
    const late = this.behind(state);
    this.recorded = state.capturing;
    if (!state.capturing) return { wrote: 0, dropped: this.dropAll(now), late: false };
    const wrote = this.write(mem, state, null);
    this.markDry(now);
    return { wrote, dropped: 0, late };
  }

  // 按驱动此刻的状态写一次：已取消的段移除，播放完的段移除；排队的采样写到 target 为止，only 不为 null 时只写该使用方
  // 和有段被截断的使用方。返回写出的采样数。读位置不匹配(头部被其他写入方改过)时从读位置重新算起
  private write(mem: Memory, state: DriverState, only: string | null): number {
    let read = this.offsetOf(state.readCount);
    if (read === null) {
      this.rebase(state.readCount);
      this.unplace();
      read = 0;
    }
    const at = this.marks(read, state.packetSamples);
    const dirty = emptySpan();
    const cut = this.cutAll(at, dirty);
    const base = this.head;
    let wrote = 0;
    for (const [owner, lane] of this.lanes) {
      if (only === null || owner === only || cut.has(lane)) wrote += this.fill(lane, at, dirty);
    }
    widen(dirty, base, this.head);
    this.flush(mem, dirty);
    this.retire(read);
    return wrote;
  }

  // 上次写之后驱动取空过、而当时有使用方仍有应写的采样写不下(或取消时已发现此情况)：续写未赶上。记录本次读到的取空次数
  private behind(state: DriverState): boolean {
    const blocked = [...this.lanes.values()].some(lane => lane.blocked);
    const late = this.missed || (blocked && this.dry >= 0 && state.dryCount !== this.dry);
    this.missed = false;
    this.dry = state.dryCount;
    return late;
  }

  // 读位置 read、驱动一包 packetSamples 个采样时的几个位置；safe 不回退
  private marks(read: number, packetSamples: number): Marks {
    this.floor = Math.max(this.floor, read + Math.max(GUARD_SAMPLES, 3 * packetSamples));
    return { safe: this.floor, target: read + AHEAD_SAMPLES };
  }

  // 位置从累计采样数 at 起算，写到的最远处即 at。头部的 writeCount 在写出采样时才修改：其他写入方改过它时，无声音要写则保持不变
  private rebase(at: bigint): void {
    this.origin = at;
    this.originIndex = Number(at & BigInt(RING_MASK));
    this.head = 0;
    this.stored = 0;
    this.floor = 0;
  }

  // 驱动的读位置转换为位置；读位置在写位置之后、或落后写位置超过一圈(头部被其他写入方改过)时为 null
  private offsetOf(readCount: bigint): number | null {
    const read = readCount - this.origin;
    const head = BigInt(this.head);
    return read > head || head - read > BigInt(RING_SAMPLES) ? null : Number(read);
  }

  // 移除已送完、未写出任何采样的段；使用方已无段时移除该使用方
  private prune(owner: string, lane: Lane): void {
    lane.clips = lane.clips.filter(c => !(done(c) && c.first === null));
    if (!lane.clips.length) this.lanes.delete(owner);
  }

  // 移除已播放完的段：已送完、排队的均已写出、写出的驱动均已取走；使用方已无段时移除该使用方
  private retire(read: number): void {
    for (const [owner, lane] of this.lanes) {
      lane.clips = lane.clips.filter(c => !(done(c) && !c.cut && (c.first === null || c.last <= read)));
      if (lane.tail && !lane.clips.includes(lane.tail)) lane.tail = null;
      if (!lane.clips.length) this.lanes.delete(owner);
    }
  }

  // 写出过的均作废(更换了共享内存、无程序在录、头部被其他写入方改过)：已写完的段移除，各使用方此后写的另起一条(见 fill)
  private unplace(): void {
    for (const [owner, lane] of this.lanes) {
      lane.cursor = null;
      lane.tail = null;
      lane.blocked = false;
      lane.clips = lane.clips.filter(c => !done(c));
      for (const clip of lane.clips) {
        clip.first = null;
        clip.last = 0;
        clip.cut = false;
      }
      if (!lane.clips.length) this.lanes.delete(owner);
    }
  }

  // 丢弃排队的采样，写出过的均作废；返回丢弃的采样数
  private dropAll(now: number): number {
    let dropped = 0;
    for (const lane of this.lanes.values()) for (const clip of lane.clips) dropped += clear(clip);
    this.unplace();
    this.markDry(now);
    return dropped;
  }

  // 正在写的一段未送完、排队的采样写完后 DRY_LIMIT_MS 内无新采样：按已送完处理
  private expire(now: number): void {
    for (const [owner, lane] of this.lanes) {
      const clip = current(lane);
      if (!clip || clip.ended || clip.dryFrom === null || now - clip.dryFrom < DRY_LIMIT_MS) continue;
      clip.ended = true;
      clip.dryFrom = null;
      this.prune(owner, lane);
    }
  }

  // 正在写的一段未送完且无排队的采样时，记录起始时刻
  private markDry(now: number): void {
    for (const lane of this.lanes.values()) {
      const clip = current(lane);
      if (clip && !clip.ended && clip.queued === 0) clip.dryFrom ??= now;
    }
  }

  // 一个使用方取消段之后立即写一次(见 write)，其他使用方排队的留待续写；取空的判断仍然进行，发现续写未赶上时留待下次续写报告。
  // 未连接、无法读取驱动的状态或无程序在录时留待下次续写
  private settle(owner: string): void {
    const mem = this.mem;
    const state = mem ? readDriverState(mem) : null;
    if (!mem || !state?.capturing) return;
    this.missed = this.behind(state);
    this.write(mem, state, owner);
  }

  // 各使用方已取消的段从共享内存中移除(见 cutLane)，返回有截断的使用方。有截断时写位置降到各使用方写到的最远处，
  // 但不低于 safe + FADE_SAMPLES
  private cutAll(at: Marks, dirty: Span): Set<Lane> {
    const cut = new Set<Lane>();
    for (const [owner, lane] of this.lanes) {
      if (!lane.clips.some(c => c.cut)) continue;
      if (this.cutLane(lane, at, dirty)) cut.add(lane);
      this.prune(owner, lane);
    }
    if (!cut.size) return cut;
    let reach = at.safe + FADE_SAMPLES;
    for (const lane of this.lanes.values()) if (lane.cursor !== null) reach = Math.max(reach, lane.cursor);
    this.head = Math.min(this.head, reach);
    return cut;
  }

  // 一个使用方中已取消的段：写出的均在 safe 之前的不处理；第一个在 safe 之后仍有写出采样的段从 safe 起淡出，
  // FADE_SAMPLES 个采样后截断；这一条的开头晚于截断处时(该段写到一半在 safe 之后另起了一条)从这一条的开头截断，
  // 该处之前无该使用方的声音，无需淡出。从 safe 之后才开始的整段移除。截断处之后写出过的各段，采样放回各自排队的开头，
  // 接着截断处重新写；其中已取消的移除。返回这一条是否有截断
  private cutLane(lane: Lane, at: Marks, dirty: Span): boolean {
    const end = lane.cursor;
    let cut: number | null = null;
    const kept: Clip[] = [];
    for (const clip of lane.clips) {
      if (cut !== null) {
        if (clip.cancelled) continue;
        requeue(lane, clip);
      } else if (clip.cut) {
        clip.cut = false;
        if (clip.first !== null && clip.last > at.safe) {
          cut = clip.first >= at.safe ? clip.first : Math.max(lane.from, Math.min(clip.last, at.safe + FADE_SAMPLES));
          if (cut === clip.first) continue;
          clip.last = cut;
        }
      }
      kept.push(clip);
    }
    lane.clips = kept;
    if (cut === null || end === null) return false;
    lane.cursor = cut;
    lane.tail = null;
    const fade = Math.max(at.safe, lane.from, cut - FADE_SAMPLES);   // 淡出自此处起；截断处即这一条的开头时无淡出
    fadeOut(lane, fade, cut);
    widen(dirty, fade, end);
    return true;
  }

  // 一个使用方排队的采样按段的先后写到 target 为止，写到 target 仍有排队的记录 blocked。返回写出的采样数。
  // 写位置在 safe 之后时接着这一条写；同一段接着写、末尾的淡出已有一部分不可修改时也从 safe 之后 PREROLL_SAMPLES 处另起一节
  private fill(lane: Lane, at: Marks, dirty: Span): number {
    let wrote = 0;
    lane.blocked = false;
    for (let clip = current(lane); clip && clip.queued > 0; clip = current(lane)) {
      const cursor = lane.cursor;
      const open = cursor !== null && cursor >= at.safe;   // 接着这一条写
      let pos = open ? cursor : at.safe + PREROLL_SAMPLES;
      const tail = Math.max(lane.seg, pos - FADE_SAMPLES);   // 接着写时，末尾的淡出自此处起
      const same = open && lane.tail === clip;              // 同一段接着写
      if (same && tail < at.safe) pos = Math.max(pos, at.safe + PREROLL_SAMPLES);   // 末尾的淡出已有一部分不可修改：待其播放完毕
      if (pos >= at.target) {
        lane.blocked = true;
        break;
      }
      if (same && tail >= at.safe) {
        // 同一段接着写，末尾的淡出仍在可修改的范围内：移除淡出直接相接
        for (let p = tail; p < pos; p++) lane.fout[p & LOCAL_MASK] = FULL_OUT;
        widen(dirty, tail, pos);
      } else {
        // 从 pos 起新的一节，淡入。接着这一条写时写位置到 pos 之间为静音；未写过、或写位置落到可修改的范围之前时
        // pos 是另起的一条的开头
        if (open) hush(lane, cursor, pos);
        else lane.from = pos;
        lane.seg = pos;
      }
      const n = Math.min(clip.queued, at.target - pos);
      this.place(lane, clip, pos, n);
      widen(dirty, pos, pos + n);
      this.head = Math.max(this.head, pos + n);
      wrote += n;
    }
    return wrote;
  }

  // 一段排队的前 n 个采样写到本地的 [pos, pos + n)：原样的采样、这一节中的淡入系数；这一条的末尾淡出
  private place(lane: Lane, clip: Clip, pos: number, n: number): void {
    for (let p = pos; p < pos + n; p++) {
      const chunk = clip.chunks[0];
      if (!chunk) break;
      const i = p & LOCAL_MASK;
      lane.raw[i] = chunk[clip.offset] ?? 0;
      lane.fin[i] = Math.min(p - lane.seg + 1, FULL_IN);
      lane.fout[i] = FULL_OUT;
      clip.queued--;
      clip.offset++;
      if (clip.offset >= chunk.length) {
        clip.chunks.shift();
        clip.offset = 0;
      }
    }
    clip.first ??= pos;
    clip.last = pos + n;
    lane.cursor = pos + n;
    lane.tail = clip;
    fadeOut(lane, Math.max(lane.seg, pos + n - FADE_SAMPLES), pos + n);
  }

  // 各使用方在 [lo, hi) 写出的采样相加，截断到 16 位，存入 scratch
  private remix(lo: number, hi: number): void {
    const lanes = [...this.lanes.values()].filter(l => l.cursor !== null && l.cursor > lo && l.from < hi);
    for (let p = lo; p < hi; p++) {
      let sum = 0;
      for (const lane of lanes) if (p >= lane.from && p < (lane.cursor ?? lane.from)) sum += valueAt(lane, p);
      this.scratch[p - lo] = clamp16(sum);
    }
  }

  // dirty 中不超过 head 的位置重新混音并写入环形缓冲(到末尾时绕回开头)，其后头部的 writeCount 写为 head
  private flush(mem: Memory, dirty: Span): void {
    const lo = dirty.lo;
    const hi = Math.min(dirty.hi, this.head);
    if (hi > lo) {
      const n = hi - lo;
      this.remix(lo, hi);
      const start = (this.originIndex + lo) & RING_MASK;
      const first = Math.min(n, RING_SAMPLES - start);
      mem.put(HEADER_BYTES + start * SAMPLE_BYTES, bytesOf(this.scratch, 0, first));
      if (first < n) mem.put(HEADER_BYTES, bytesOf(this.scratch, first, n - first));
    }
    if (this.head !== this.stored) {
      mem.setU64(OFFSET.writeCount, this.origin + BigInt(this.head));
      this.stored = this.head;
    }
  }
}
