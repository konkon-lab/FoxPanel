// 翻译的调度：逐句翻译，需要时加载模型，闲置足够时间后释放，收到下一句时重新加载；模型文件的操作也排入同一队列。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { unlessAborted } from '../../_shared/abortable.ts';
import { errorText } from '../../_shared/util.ts';
import type { Engine } from './engine.ts';

export interface DeskDeps {
  ready(): boolean;               // 模型文件是否已下载完整；未完整时不加载
  load(): Promise<Engine>;        // 加载模型；加载失败时抛出异常
  idleMs: number;                 // 闲置超过此时长后释放模型(毫秒)
  log: MainContext['log'];
  changed(): void;                // error 变了
}

const CLOSED = 'the component is closing';
export const NO_MODEL = 'the translation model is not downloaded';

export class Desk {
  private readonly deps: DeskDeps;
  private readonly closing = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();
  private engine: Engine | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  error: Error | null = null;   // 最近一次加载失败的原因，加载成功后清除

  constructor(deps: DeskDeps) {
    this.deps = deps;
  }

  // 回答一条提示词；signal 中止时立即以其原因失败：排队中的任务不再执行，执行中的任务中止
  answer(prompt: string, signal: AbortSignal): Promise<string> {
    const both = AbortSignal.any([signal, this.closing.signal]);
    return unlessAborted(this.run(async () => {
      both.throwIfAborted();
      const engine = await this.need();
      both.throwIfAborted();
      return engine.answer(prompt, both);
    }), both);
  }

  // 预先加载模型
  async prepare(): Promise<void> {
    await this.run(() => this.need());
  }

  // 队列中的任务完成后释放模型
  release(): Promise<void> {
    return this.run(() => this.unload());
  }

  // 队列中的任务完成后释放模型，再执行 then：已加载的模型会锁定文件，释放后方可操作；文件即将变更，上次加载失败的原因随之失效
  vacate(then: () => Promise<void>): Promise<void> {
    return this.run(async () => {
      await this.unload();
      this.fault(null);
      await then();
    });
  }

  // 停用：中止执行中的任务，取消排队的任务并释放模型；释放完成后返回
  async close(): Promise<void> {
    this.closing.abort(new Error(CLOSED));
    await this.queue;
    await this.unload();
  }

  // 将任务加入队列；完成后重新开始闲置计时
  private run<T>(job: () => Promise<T>): Promise<T> {
    const done = this.queue.then(() => {
      clearTimeout(this.timer);
      return job();
    }).finally(() => this.rest());
    this.queue = done.catch(() => undefined);
    return done;
  }

  private rest(): void {
    clearTimeout(this.timer);
    if (!this.engine || this.closing.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.release().then(() => this.deps.log('model unloaded: idle'), (e: unknown) => this.deps.log(`cannot unload the model: ${errorText(e)}`, 'error'));
    }, this.deps.idleMs);
  }

  private async need(): Promise<Engine> {
    this.closing.signal.throwIfAborted();
    if (this.engine) return this.engine;
    if (!this.deps.ready()) throw new Error(NO_MODEL);
    const started = performance.now();
    try {
      this.engine = await this.deps.load();
      this.fault(null);
    } catch (e) {
      this.fault(e instanceof Error ? e : new Error(errorText(e)));
      throw e;
    }
    this.deps.log(`model loaded in ${Math.round(performance.now() - started)} ms`);
    return this.engine;
  }

  private async unload(): Promise<void> {
    clearTimeout(this.timer);
    const { engine } = this;
    this.engine = null;
    await engine?.close();
  }

  private fault(error: Error | null): void {
    if (this.error === error) return;
    this.error = error;
    this.deps.changed();
  }
}
