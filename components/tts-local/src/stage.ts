// 合成调度：任务逐个执行，按任务所需加载对应模型组(并释放另一组)。

import type { Line, LoadModel, Model, Timbre } from './engine.ts';
import type { Gpu } from './gpu.ts';
import type { Pack } from './state.ts';
import { unlessAborted } from '../../_shared/abortable.ts';
import { errorText } from '../../_shared/util.ts';

const SPARE = 512 * 1024 ** 2;   // 加载模型后需保留的最小显存(字节)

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
  private model: Model | null = null;
  state: StageState = { pack: null, loading: false, error: null, failed: null };

  constructor(deps: StageDeps) {
    this.deps = deps;
  }

  // 任务入队：执行时加载所需模型组后运行。until 中止时立即以其原因失败：排队中的任务不再加载和执行，正在进行的合成停止
  run<T>(pack: Pack, job: (speaker: Speaker) => Promise<T>, until?: AbortSignal): Promise<T> {
    const signal = until ? AbortSignal.any([until, this.closing.signal]) : this.closing.signal;
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    const done = this.queue.then(async () => {
      signal.throwIfAborted();
      return job(this.speaker(await this.need(pack), signal));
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

  private async unload(): Promise<void> {
    const model = this.model;
    if (!model) return;
    this.model = null;
    await model.close();
    this.set({ pack: null });
  }

  // 加载 pack 组模型并预热；已加载的是这一组时直接使用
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
      const model = this.model = await this.deps.load(plan.talker, plan.codec);
      await this.deps.warm(pack, this.speaker(model, this.closing.signal));
      this.deps.log(`${pack} model ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      this.set({ loading: false });
      return model;
    } catch (e) {
      await this.model?.close();
      this.model = null;
      this.set({ pack: null, loading: false, error: e instanceof Error ? e : new Error(errorText(e)), failed: pack });
      throw e;
    }
  }

  // 剩余显存不足时抛出 LowMemory；无法读取显存信息时不做限制
  private check(need: number): void {
    const m = this.deps.gpu.memory();
    if (m && m.total - m.used < need + SPARE) throw new LowMemory(m.total - m.used, need + SPARE);
  }

  // 交给任务的模型：signal 中止后不再开始，进行中的合成停止，均以其原因失败
  private speaker(model: Model, signal: AbortSignal): Speaker {
    return {
      async say(line) {
        signal.throwIfAborted();
        try {
          return await model.say({ ...line, onAudio: () => !signal.aborted });
        } catch (e) {
          signal.throwIfAborted();
          throw e;
        }
      },
      async timbre(samples, text) {
        signal.throwIfAborted();
        return model.timbre(samples, text);
      },
    };
  }
}
