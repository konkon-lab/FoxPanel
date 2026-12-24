// 识别文字的工作线程的调用端：每次识别分配一个编号，将位图发送给线程，线程返回的各行交给对应的调用。
// 运行库无法加载、线程出错或退出后，进行中及之后的各次识别均返回失败。
// 停止时发送 close，线程自行释放模型和运行库后退出(若直接终止线程，这些原生内存将残留在进程中)；
// 线程此前已出错或超过 CLOSE_MS 仍未退出时方终止。被终止线程中的会话和线程池不会释放，因此启动线程的一方
// 自身也须保持加载运行库(main.ts)：运行库不随被终止的线程卸载。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { type WorkerLink, workerStop } from '../../_shared/worker-link.ts';
import { type FromWorker, type Seen, type ToWorker, transferOf } from './ocr-protocol.ts';

export const CLOSE_MS = 10_000;   // 停止时等待线程自行退出的最长时间(毫秒)

// 和工作线程之间的连接(测试里用假的)
export type Link = WorkerLink<ToWorker, FromWorker>;

// 线程的状态：加载运行库中、可用；broken 和 gone 不再接受识别，reason 是原因
export type ThreadState =
  | { kind: 'loading' | 'ready' }
  | { kind: 'broken'; reason: string }   // 运行库无法加载，或加载完成之前线程出错、退出：新线程同样无法加载
  | { kind: 'gone'; reason: string };    // 加载完成之后线程出错、退出，或已由本端停止：新线程可用

// 主进程部分使用的调用端
export interface OcrPort {
  readonly state: ThreadState;
  // 识别一张位图里的文字。位图的像素转移给线程，此后传入的 bitmap 不可再用，成功时结果里交回同一份像素。
  // signal 中止时这一次作废并按 signal 的原因失败；模型加载不了、识别出错、线程不能用时也失败
  read(bitmap: Bitmap, signal: AbortSignal): Promise<Seen>;
  unload(): Promise<void>;         // 令线程释放已加载的模型；释放完成(或线程已不可用)后返回
  stop(): Promise<void>;           // 停止线程：进行中的各次返回失败，线程释放模型和运行库后退出；线程退出后返回
}

interface Waiting {
  resolve(seen: Seen): void;
  reject(reason: unknown): void;
}

// changed：线程自行变为不可用(broken、gone)；closeMs：停掉时等线程自己退出最多多少毫秒
export function connect(link: Link, log: MainContext['log'], changed: () => void, closeMs = CLOSE_MS): OcrPort {
  const jobs = new Map<number, Waiting>();   // 进行中的识别：编号 → 等待结果的一方
  const unloads: (() => void)[] = [];        // 等待线程释放模型的回调
  let next = 0;                              // 最近用掉的编号
  let state: ThreadState = { kind: 'loading' };
  const life = workerStop(link, {
    close: { kind: 'close' }, ms: closeMs, name: 'recognition', log,
    down: error => fail(state.kind === 'loading' ? 'broken' : 'gone', `recognition thread stopped: ${error ?? 'it exited'}`),
  });

  // 线程变为不可用：进行中的各次返回失败，等待释放模型的调用直接结束
  const end = (kind: 'broken' | 'gone', reason: string): void => {
    state = { kind, reason };
    for (const job of jobs.values()) job.reject(new Error(reason));
    jobs.clear();
    for (const done of unloads.splice(0)) done();
  };

  // 线程自行变为不可用：记日志并通知；已不可用(包括由本端停止)的不再处理
  const fail = (kind: 'broken' | 'gone', reason: string): void => {
    if ('reason' in state) return;
    end(kind, reason);
    log(reason, 'error');
    changed();
  };

  link.onMessage(m => {
    if (m.kind === 'ready') {
      if (state.kind === 'loading') state = { kind: 'ready' };
      log(`onnxruntime ${m.version} loaded`);
    }
    else if (m.kind === 'broken') fail('broken', `cannot load onnxruntime: ${m.error}`);
    else if (m.kind === 'noGpu') log(`cannot use the graphics card, recognition runs on the processor: ${m.error}`, 'warn');
    else if (m.kind === 'unloaded') unloads.shift()?.();
    else if (m.kind === 'closed') {
      if (m.error !== null) log(`the recognition thread could not release its models: ${m.error}`, 'warn');
    }
    else {
      const job = jobs.get(m.job);
      if (!job) return;
      jobs.delete(m.job);
      if (m.kind === 'failed') job.reject(new Error(m.error));
      else {
        log(`read ${m.lines.length} lines: detection ${m.detMs} ms, recognition ${m.recMs} ms`);
        job.resolve({ lines: m.lines, bitmap: m.bitmap });
      }
    }
  });

  return {
    get state() { return state; },
    read(bitmap, signal) {
      if ('reason' in state) return Promise.reject(new Error(state.reason));
      if (signal.aborted) return Promise.reject(signal.reason);
      const job = ++next;
      return new Promise<Seen>((resolve, reject) => {
        const abort = (): void => {
          if (!jobs.delete(job)) return;
          link.post({ kind: 'cancel', job });
          reject(signal.reason);
        };
        signal.addEventListener('abort', abort, { once: true });
        const settle = <T>(fn: (v: T) => void) => (v: T): void => {
          signal.removeEventListener('abort', abort);
          fn(v);
        };
        jobs.set(job, { resolve: settle(resolve), reject: settle(reject) });
        link.post({ kind: 'read', job, bitmap }, transferOf(bitmap));
      });
    },
    unload() {
      if ('reason' in state) return Promise.resolve();
      return new Promise<void>(resolve => {
        unloads.push(resolve);
        link.post({ kind: 'unload' });
      });
    },
    stop() {
      if (!('reason' in state)) end('gone', 'recognition thread stopped');
      return life.stop();
    },
  };
}
