// 组件经宿主转来的虚拟麦克风调用：收窄参数，按「组件的一次加载 + 片段编号」把声音交给对应麦克风的 Feed。
// 片段在哪一支、处于何种情况均由 Feed 保存，此处按编号在各支中查找。
// 组件的每一次加载在 Feed 中是一个使用方，键为「组件 id#序号」：forget 之后序号加一，已取消的段在旧键下淡出完毕，
// 重新加载的实例的编号重新开始。同一次加载中，该编号的段仍在 Feed 中(排队、播放中、已取消并在淡出)时 begin 返回 false。
// 开始时对应麦克风不可用的一段整段不接受，其后续调用被忽略；已取消的段此后到达的采样同样忽略。
// 日志的来源为组件 id；同一组件、同一原因在 LOG_MS 内只记一行，重新加载后重新计。

import type { Log } from '../logs.ts';
import type { AudioResult, Feed } from './feed.ts';
import { isMicIndex } from './mics.ts';

export const CHUNK_MAX_BYTES = 48000;   // 一块采样的最大字节数(0.5 秒)
const LOG_MS = 10_000;                  // 同一组件、同一原因的日志的最小间隔(毫秒)
const NO_SAMPLES = new Int16Array(0);

export interface RouterDeps {
  feeds: readonly Feed[];                       // 各支麦克风，下标为编号
  now(): number;                                // 单调时钟(毫秒)
  started(): void;                              // 有声音进入队列：续写需开始运行
  log: Log;                                     // 来源为组件 id
}

// 组件的一次加载
interface Instance {
  readonly component: string;
  readonly serial: number;                // 序号：从 1 起，forget 一次加一
  readonly owner: string;                 // 交给 Feed 的使用方键：组件 id#序号
  readonly logged: Map<string, number>;   // 原因 → 上次记日志的时刻
}

const instanceOf = (component: string, serial: number): Instance => ({
  component, serial, owner: `${component}#${serial}`, logged: new Map<string, number>(),
});

// 片段编号：仅安全正整数有效，其余为 null
const clipOf = (raw: unknown): number | null => (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null);

// 一块采样：二进制数据(ArrayBuffer 或其视图)、字节数为偶数且不超过 CHUNK_MAX_BYTES 时复制为 16 位采样，其余为 null
function samplesOf(raw: unknown): Int16Array | null {
  let bytes: Uint8Array;
  if (raw instanceof ArrayBuffer) bytes = new Uint8Array(raw);
  else if (ArrayBuffer.isView(raw)) bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  else return null;
  if (bytes.byteLength % 2 !== 0 || bytes.byteLength > CHUNK_MAX_BYTES) return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Int16Array(copy.buffer);
}

// 仍存在且未取消的一段不接受采样时日志中的原因
const AUDIO_REASONS: Readonly<Record<Exclude<AudioResult, 'ok' | 'unknown' | 'cancelled'>, string>> = {
  ended: 'the clip has already ended',
  full: 'too much audio is queued for this component',
};

export class Router {
  private readonly deps: RouterDeps;
  private readonly instances = new Map<string, Instance>();   // 组件 id → 其当前的一次加载

  constructor(deps: RouterDeps) {
    this.deps = deps;
  }

  begin(component: string, rawClip: unknown, mic: unknown): boolean {
    const inst = this.instance(component);
    const clip = clipOf(rawClip);
    if (clip === null || !isMicIndex(mic)) return this.refuse(inst, 'args', 'clip or microphone number is invalid');
    if (this.deps.feeds.some(f => f.has(inst.owner, clip))) return this.refuse(inst, 'queued', `clip ${clip} is still queued`);
    const feed = this.deps.feeds[mic];
    if (!feed?.attached) return this.refuse(inst, `mic${mic}`, `microphone ${mic} is not ready`);
    if (!feed.begin(inst.owner, clip, this.deps.now())) return this.refuse(inst, 'refused', `clip ${clip} refused: the number is in use or too many clips are queued`);
    this.deps.started();
    return true;
  }

  // 不存在、已取消的一段的采样予以忽略；格式不符的一块不交给 Feed，以空的一块查询该段的情况，仍存在且未取消时记日志
  audio(component: string, rawClip: unknown, data: unknown): void {
    const found = this.find(component, rawClip);
    if (!found) return;
    const { inst, clip } = found;
    const pcm = samplesOf(data);
    const result = this.offer(inst.owner, clip, pcm ?? NO_SAMPLES);
    if (result === 'unknown' || result === 'cancelled') return;
    if (!pcm) return void this.refuse(inst, 'chunk', `audio for clip ${clip} dropped: not 16-bit PCM of at most ${CHUNK_MAX_BYTES} bytes`);
    if (result !== 'ok') return void this.refuse(inst, result, `audio for clip ${clip} dropped: ${AUDIO_REASONS[result]}`);
    this.deps.started();
  }

  end(component: string, rawClip: unknown): void {
    const found = this.find(component, rawClip);
    if (found) for (const feed of this.deps.feeds) feed.end(found.inst.owner, found.clip);
  }

  cancel(component: string, rawClip: unknown): void {
    const found = this.find(component, rawClip);
    if (found && this.deps.feeds.some(f => f.cancel(found.inst.owner, found.clip))) this.deps.started();
  }

  // 组件已卸载、重新加载或进程已退出：该次加载在各支麦克风上的段均取消(在旧键下淡出完毕)，
  // 此后的调用计为下一次加载：新的使用方键，编号重新开始，日志重新计数
  forget(component: string): void {
    const inst = this.instances.get(component);
    if (!inst) return;
    for (const feed of this.deps.feeds) feed.forget(inst.owner);
    this.instances.set(component, instanceOf(component, inst.serial + 1));
    this.deps.started();
  }

  // 一块采样交给该段所在的一支(同一编号至多在一支上)；各支中均无该段时为 unknown
  private offer(owner: string, clip: number, pcm: Int16Array): AudioResult {
    for (const feed of this.deps.feeds) {
      const result = feed.audio(owner, clip, pcm, this.deps.now());
      if (result !== 'unknown') return result;
    }
    return 'unknown';
  }

  // 组件当前的一次加载；尚无时新建，序号为 1
  private instance(component: string): Instance {
    const found = this.instances.get(component);
    if (found) return found;
    const inst = instanceOf(component, 1);
    this.instances.set(component, inst);
    return inst;
  }

  // 组件当前的一次加载和收窄后的片段编号；编号不合法、或组件从未开始过一段时为 null
  private find(component: string, rawClip: unknown): { inst: Instance; clip: number } | null {
    const clip = clipOf(rawClip);
    const inst = this.instances.get(component);
    return clip !== null && inst ? { inst, clip } : null;
  }

  // 记一行警告，来源为组件 id(同一次加载中同一原因限频)，返回 false
  private refuse(inst: Instance, reason: string, text: string): false {
    const now = this.deps.now();
    const last = inst.logged.get(reason);
    if (last === undefined || now - last >= LOG_MS) {
      inst.logged.set(reason, now);
      this.deps.log(`virtual microphone: ${text}`, 'warn', inst.component);
    }
    return false;
  }
}
