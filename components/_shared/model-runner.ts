// 模型的调度：任务逐个执行，按任务所需加载一组模型(同一时间只加载一组)；闲置超时或须提前释放时释放，有新任务时重新加载。
// 模型文件的删除排在同一队列中：已加载的模型占用文件，释放后方可操作。

import { unlessAborted } from './abortable.ts';
import { errorText } from './util.ts';

const CHECK_MS = 10_000;   // 检查是否须提前释放的间隔(毫秒)
const CLOSED = 'the component is closing';

// 一组模型如何加载和释放
export interface ModelPack<M> {
  name: string;                            // 日志和错误文字中的名称
  idleMs: number;                          // 闲置多久后释放(毫秒)；0 表示常驻
  ready(): boolean;                        // 模型文件是否已下载完整；不完整时不加载
  load(closing: AbortSignal): Promise<M>;  // 加载；失败时抛出，并自行释放已加载的部分。closing 在组件停用时中止
}

export interface RunnerDeps<P extends string, M> {
  packs: Readonly<Record<P, ModelPack<M>>>;
  early?(): string | null;   // 须提前释放模型的原因，不必释放时为 null；提供时在空闲期间定时检查
  log(text: string, level?: 'info' | 'warn' | 'error'): void;
  changed(): void;           // state 变了
}

export interface RunnerState<P extends string> {
  pack: P | null;                             // 已加载或正在加载的一组
  loading: boolean;
  fault: { pack: P; error: Error } | null;    // 最近一次加载失败的组及原因；加载成功或该组的文件即将变更时清除
}

export class ModelRunner<P extends string, M extends { close(): Promise<void> }> {
  private readonly deps: RunnerDeps<P, M>;
  private readonly closing = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;         // 排队中和执行中的任务数
  private model: M | null = null;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private check: ReturnType<typeof setInterval> | undefined;
  state: RunnerState<P> = { pack: null, loading: false, fault: null };

  constructor(deps: RunnerDeps<P, M>) {
    this.deps = deps;
  }

  // 任务入队，轮到时加载 pack 组后执行；文件未下载完整时不入队，立即失败。
  // until 中止时立即以其原因失败：排队中的任务不再加载和执行，执行中的由 job 依据 signal 停止；组件停用时 signal 同样中止
  async run<T>(pack: P, job: (model: M, signal: AbortSignal) => Promise<T>, until?: AbortSignal): Promise<T> {
    const signal = until ? AbortSignal.any([until, this.closing.signal]) : this.closing.signal;
    signal.throwIfAborted();
    this.assertReady(pack);
    return unlessAborted(this.enqueue(async () => {
      signal.throwIfAborted();
      const model = await this.need(pack);
      signal.throwIfAborted();
      return job(model, signal);
    }), signal);
  }

  // 队列中的任务完成后释放模型
  release(): Promise<void> {
    return this.enqueue(() => this.unload());
  }

  // 队列中的任务完成后执行 then，变更 pack 组的文件：该组已加载时先行释放，其加载失败的原因随之失效
  vacate(pack: P, then: () => Promise<void>): Promise<void> {
    return this.enqueue(async () => {
      if (this.state.pack === pack) await this.unload();
      if (this.state.fault?.pack === pack) this.set({ fault: null });
      await then();
    });
  }

  // 停用：中止执行中的任务，取消排队的任务并释放模型；释放完成后返回
  async close(): Promise<void> {
    this.closing.abort(new Error(CLOSED));
    await this.queue;
    await this.unload();
  }

  // 任务加入队列；队列为空后开始计闲置时间
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    this.waiting++;
    clearTimeout(this.idle);
    const done = this.queue.then(job).finally(() => {
      this.waiting--;
      this.rest();
    });
    this.queue = done.catch(() => undefined);
    return done;
  }

  private rest(): void {
    const { pack } = this.state;
    if (this.waiting || pack === null) return;
    const { idleMs } = this.deps.packs[pack];
    if (idleMs) this.idle = setTimeout(() => this.drop('idle'), idleMs);
  }

  // 空闲时释放已加载的模型，日志中写明原因
  private drop(why: string): void {
    const { pack } = this.state;
    if (pack === null) return;
    const { packs, log } = this.deps;
    this.release().then(() => log(`${packs[pack].name} unloaded: ${why}`), (e: unknown) => log(`cannot unload the model: ${errorText(e)}`, 'error'));
  }

  // 文件未下载完整时抛出，不记为加载失败。入队时和轮到时各检查一次：排队期间文件可能被删除
  private assertReady(pack: P): void {
    const wanted = this.deps.packs[pack];
    if (!wanted.ready()) throw new Error(`${wanted.name} not downloaded`);
  }

  private async need(pack: P): Promise<M> {
    if (this.model && this.state.pack === pack) return this.model;
    this.assertReady(pack);
    const { packs, early, log } = this.deps;
    this.set({ loading: true });
    try {
      await this.unload();
      this.set({ pack });
      const started = Date.now();
      const model = this.model = await packs[pack].load(this.closing.signal);
      log(`${packs[pack].name} loaded in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      if (early) {
        this.check = setInterval(() => {
          const why = this.waiting ? null : early();
          if (why !== null) this.drop(why);
        }, CHECK_MS);
      }
      this.set({ loading: false, fault: null });
      return model;
    } catch (e) {
      this.set({ pack: null, loading: false, fault: { pack, error: e instanceof Error ? e : new Error(errorText(e)) } });
      throw e;
    }
  }

  private async unload(): Promise<void> {
    clearTimeout(this.idle);
    clearInterval(this.check);
    const { model } = this;
    if (!model) return;
    this.model = null;
    try {
      await model.close();
    } finally {
      this.set({ pack: null });
    }
  }

  private set(next: Partial<RunnerState<P>>): void {
    this.state = { ...this.state, ...next };
    this.deps.changed();
  }
}
