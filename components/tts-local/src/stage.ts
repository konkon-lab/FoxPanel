// 合成调度：任务逐个执行，按任务所需加载对应模型组(并释放另一组)；空闲超时或显存即将被其他程序耗尽时释放模型。
// 使用显卡时降低自身调度优先级，优先保障其他程序。

import type { Line, LoadModel, Model, Timbre } from './engine.ts';
import type { Gpu } from './gpu.ts';
import type { Pack } from './state.ts';
import { unlessAborted } from '../../_shared/abortable.ts';
import { errorText } from '../../_shared/util.ts';

const STUCK_MS = 1000;           // 使用显卡期间超过此时长无进展时取消降低优先级，直至当前步骤完成(毫秒)
const WATCH_MS = 100;            // 使用显卡期间的检查间隔(毫秒)
const REST_MS = 10_000;          // 空闲时检查是否释放模型的间隔(毫秒)
const SPARE = 512 * 1024 ** 2;   // 加载模型后需保留的最小显存(字节)
const LOW = 256 * 1024 ** 2;     // 模型已加载且空闲时，剩余显存低于此值即释放模型(字节)

// 一组模型怎么加载
export interface Plan {
  talker: string;   // 两个模型文件的路径
  codec: string;
  memory: number;   // 加载后用多少显存(字节)：权重、缓存和计算用的缓冲
}

// 供任务使用的模型：合成语句，从参考音频提取音色
export interface Speaker {
  say(line: Omit<Line, 'onAudio'>): Promise<Float32Array>;
  timbre(samples: Float32Array, text: string): Promise<Timbre>;
}

export interface StageDeps {
  load: LoadModel;
  gpu: Gpu;
  plan(pack: Pack): Plan;                                              // 这组模型怎么加载
  warm(pack: Pack, speaker: Speaker): Promise<void>;                   // 加载完成后预热合成一句：使驱动编译着色器，并检查能否正常发声
  log(text: string, level?: 'info' | 'warn' | 'error'): void;
  changed(): void;                                                     // state 变了
  idleMs(pack: Pack): number;                                          // 该模型组空闲多久后释放(毫秒)；0 表示常驻
}

// 剩余显存不足以加载模型；free、need 分别为剩余和所需字节数
export class LowMemory extends Error {
  readonly free: number;
  readonly need: number;

  constructor(free: number, need: number) {
    const gb = (n: number): string => (n / 1024 ** 3).toFixed(1);
    super(`not enough GPU memory: ${gb(free)} GB free, ${gb(need)} GB needed`);
    this.free = free;
    this.need = need;
  }
}

// 加载着哪组模型；最近一次加载不了时 error 是原因、failed 是哪一组，再加载时清掉
export interface StageState {
  pack: Pack | null;
  loading: boolean;
  error: Error | null;
  failed: Pack | null;
}

const CLOSED = 'the component is closing';

export class Stage {
  private readonly deps: StageDeps;
  private readonly closing = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;         // 排队中及执行中的任务数
  private model: Model | null = null;
  private done = 0;            // 最近一个任务完成的时间
  private timer: ReturnType<typeof setInterval> | undefined;
  state: StageState = { pack: null, loading: false, error: null, failed: null };

  constructor(deps: StageDeps) {
    this.deps = deps;
  }

  // 任务入队：执行时加载所需模型组后运行。until 中止时立即以其原因失败：排队中的任务不再加载和执行，正在进行的合成停止
  run<T>(pack: Pack, job: (speaker: Speaker) => Promise<T>, until?: AbortSignal): Promise<T> {
    const signal = until ? AbortSignal.any([until, this.closing.signal]) : this.closing.signal;
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    this.waiting++;
    const done = this.queue.then(async () => {
      signal.throwIfAborted();
      return job(this.speaker(await this.need(pack), work => this.yielding(work), signal));
    }).finally(() => {
      this.waiting--;
      this.done = Date.now();
    });
    this.queue = done.catch(() => undefined);
    return unlessAborted(done, signal);
  }

  // 队列中的任务完成后释放模型，有新任务时重新加载
  release(): Promise<void> {
    return this.vacate(null, () => Promise.resolve());
  }

  // 队列中的任务完成后，若已加载的是 pack 组(null 表示任意组)则释放，随后执行 then：已加载的模型占用文件，释放后方可操作
  vacate(pack: Pack | null, then: () => Promise<void>): Promise<void> {
    const done = this.queue.then(async () => {
      if (pack === null || this.state.pack === pack) await this.unload();
      await then();
    });
    this.queue = done.catch(() => undefined);
    return done;
  }

  // 停用：中止当前合成，取消排队任务并释放模型，释放完成后返回
  async close(): Promise<void> {
    this.closing.abort(new Error(CLOSED));
    await this.queue;
    await this.unload();
  }

  private set(next: Partial<StageState>): void {
    this.state = { ...this.state, ...next };
    this.deps.changed();
  }

  // 模型已加载且空闲时：空闲超时或显存即将耗尽则释放
  private rest(): void {
    const { pack } = this.state;
    if (this.waiting || !pack) return;
    const { gpu, log } = this.deps;
    const idle = this.deps.idleMs(pack);
    const m = gpu.memory();
    const why = idle && Date.now() - this.done >= idle ? 'idle' : m && m.total - m.used < LOW ? 'GPU memory is running out' : '';
    if (!why) return;
    clearInterval(this.timer);
    this.release().then(() => log(`${pack} model unloaded: ${why}`), (e: unknown) => log(`cannot unload the model: ${errorText(e)}`, 'error'));
  }

  private async unload(): Promise<void> {
    clearInterval(this.timer);
    const model = this.model;
    if (!model) return;
    this.model = null;
    await model.close();
    this.set({ pack: null });
  }

  // 加载 pack 组模型；加载和首句合成期间不降低优先级：显卡被占满时加载将无法完成
  private async need(pack: Pack): Promise<Model> {
    this.closing.signal.throwIfAborted();
    if (this.model && this.state.pack === pack) return this.model;
    this.set({ loading: true, error: null, failed: null });
    await this.unload();
    this.set({ pack });
    const started = Date.now();
    try {
      const plan = this.deps.plan(pack);
      this.check(plan.memory);
      this.deps.gpu.yield(false);
      const model = this.model = await this.deps.load(plan.talker, plan.codec);
      await this.deps.warm(pack, this.speaker(model, work => work(() => undefined), this.closing.signal));
      this.deps.log(`${pack} model ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      this.timer = setInterval(() => this.rest(), REST_MS);
      this.set({ loading: false });
      return model;
    } catch (e) {
      await this.model?.close();
      this.model = null;
      this.set({ pack: null, loading: false, error: e instanceof Error ? e : new Error(errorText(e)), failed: pack });
      throw e;
    } finally {
      this.deps.gpu.yield(true);
    }
  }

  // 剩余显存不足时抛出 LowMemory；无法读取显存信息时不做限制
  private check(need: number): void {
    const m = this.deps.gpu.memory();
    if (m && m.total - m.used < need + SPARE) throw new LowMemory(m.total - m.used, need + SPARE);
  }

  // 模型的两项操作均经 use 使用显卡；use 提供的 moved 在有进展时调用。signal 中止后不再开始，进行中的合成停止，均以其原因失败
  private speaker(model: Model, use: <T>(work: (moved: () => void) => Promise<T>) => Promise<T>, signal: AbortSignal): Speaker {
    return {
      async say(line) {
        signal.throwIfAborted();
        try {
          return await use(moved => model.say({ ...line, onAudio: () => { moved(); return !signal.aborted; } }));
        } catch (e) {
          signal.throwIfAborted();
          throw e;
        }
      },
      async timbre(samples, text) {
        signal.throwIfAborted();
        return use(() => model.timbre(samples, text));
      },
    };
  }

  // 使用显卡执行一步：默认降低优先级让渡其他程序；显卡占满且长时间无进展时暂停让渡，当前步骤完成后恢复
  private async yielding<T>(work: (moved: () => void) => Promise<T>): Promise<T> {
    let last = Date.now();
    let pushing = false;
    const watch = setInterval(() => {
      if (pushing || Date.now() - last < STUCK_MS) return;
      pushing = true;
      this.deps.gpu.yield(false);
    }, WATCH_MS);
    try {
      return await work(() => { last = Date.now(); });
    } finally {
      clearInterval(watch);
      if (pushing) this.deps.gpu.yield(true);
    }
  }
}
