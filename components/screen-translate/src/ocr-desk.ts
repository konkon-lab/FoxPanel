// 识别文字的调度：持有工作线程，首次识别时启动；识别、释放模型、模型文件的操作排入同一队列，逐项执行。
// 运行库加载完成之后出错或退出的线程、识别超时的线程(可能已无响应)由新线程替换；闲置足够时间后令线程释放模型。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { unlessAborted } from '../../_shared/abortable.ts';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { errorText } from '../../_shared/util.ts';
import { connect, type Link, type OcrPort } from './ocr-client.ts';
import type { Seen } from './ocr-protocol.ts';

export const READ_MS = 30_000;       // 一次识别的最长等待时间(毫秒)，包括排队的时间
export const IDLE_MS = 5 * 60_000;   // 闲置超过该时长(毫秒)后工作线程释放模型

export interface DeskDeps {
  check(): void;        // 每次识别之前调用：运行库缺失或模型组未下载完整时抛出异常
  start(): Link;        // 启动工作线程；无法启动时抛出异常
  log: MainContext['log'];
  changed(): void;      // fault 变了
}

const CLOSED = 'the component is closing';

export class Desk {
  private readonly deps: DeskDeps;
  private readonly closing = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();
  private thread: OcrPort | null = null;
  private readonly retired: Promise<void>[] = [];   // 已替换的各线程的结束过程
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: DeskDeps) {
    this.deps = deps;
  }

  // 工作线程不能使用的原因；可使用或尚未启动时为 null
  get fault(): string | null {
    const state = this.thread?.state;
    return state && 'reason' in state ? state.reason : null;
  }

  // 识别一张位图里的文字，位图的像素转移给线程，成功时结果里交回同一份像素。
  // signal 中止时立即按其原因失败；到 READ_MS 仍无结果时失败，并替换线程
  read(bitmap: Bitmap, signal: AbortSignal): Promise<Seen> {
    const late = new AbortController();
    const until = AbortSignal.any([signal, late.signal, this.closing.signal]);
    const timer = setTimeout(() => {
      const why = `recognition did not finish in ${READ_MS} ms`;
      late.abort(new Error(why));
      this.replace(why);
    }, READ_MS);
    const done = this.run(async () => {
      until.throwIfAborted();
      const thread = this.need();
      clearTimeout(this.idle);
      try {
        return await thread.read(bitmap, until);
      } finally {
        this.rest();
      }
    });
    return unlessAborted(done, until).finally(() => clearTimeout(timer));
  }

  // 队列中的任务完成后令线程释放模型，再执行 then：已加载的模型占用文件，释放后方可删除；then 完成之前不开始识别
  vacate(then: () => Promise<void>): Promise<void> {
    return this.run(async () => {
      await this.thread?.unload();
      await then();
    });
  }

  // 停用：进行中和排队中的识别失败，线程释放模型和运行库后退出；队列中的任务完成、各线程均退出后返回
  async close(): Promise<void> {
    this.closing.abort(new Error(CLOSED));
    clearTimeout(this.idle);
    const { thread } = this;
    this.thread = null;
    await Promise.all([thread?.stop(), this.queue, ...this.retired]);
  }

  // 将任务加入队列
  private run<T>(job: () => Promise<T>): Promise<T> {
    const done = this.queue.then(job);
    this.queue = done.catch(() => undefined);
    return done;
  }

  // 可使用的线程：尚未启动或已由新线程替换时启动。运行库无法加载的线程不替换，识别以其原因失败
  private need(): OcrPort {
    this.deps.check();
    const state = this.thread?.state;
    if (state?.kind === 'gone') this.replace(state.reason);
    return this.thread ??= connect(this.deps.start(), this.deps.log, this.deps.changed);
  }

  // 停止当前的线程，下次识别时启动新线程
  private replace(why: string): void {
    const { thread } = this;
    if (!thread) return;
    this.thread = null;
    this.deps.log(`the recognition thread is replaced: ${why}`, 'warn');
    this.retired.push(thread.stop().catch((e: unknown) => this.deps.log(`cannot stop the recognition thread: ${errorText(e)}`, 'error')));
    this.deps.changed();
  }

  // 一次识别结束：重新开始闲置计时
  private rest(): void {
    clearTimeout(this.idle);
    if (this.closing.signal.aborted) return;
    this.idle = setTimeout(() => {
      this.run(async () => this.thread?.unload()).catch((e: unknown) => this.deps.log(`cannot unload the models: ${errorText(e)}`, 'error'));
    }, IDLE_MS);
  }
}
