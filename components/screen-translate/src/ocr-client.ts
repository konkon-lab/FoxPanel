// 识别文字的工作线程的调用端：每次识别分配一个编号，将位图和所用模型组发送给线程，线程返回的各行交给对应的调用。
// 运行库无法加载、线程出错或退出后，进行中及之后的各次识别均返回失败。
// 停止时发送 close，线程自行释放模型和运行库后退出(若直接终止线程，这些原生内存将残留在进程中)；
// 线程已不可用或超过 CLOSE_MS 仍未退出时方终止。被终止线程中的会话和线程池不会释放，因此启动线程的一方
// 自身也须保持加载运行库(main.ts)：运行库不随被终止的线程卸载。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { type WorkerLink, workerStop } from '../../_shared/worker-link.ts';
import { type FromWorker, type Reader, type Seen, type ToWorker, transferOf } from './ocr-protocol.ts';
import type { Enhance } from './settings.ts';

export const CLOSE_MS = 10_000;   // 停止时等待线程自行退出的最长时间(毫秒)

// 和工作线程之间的连接(测试里用假的)
export type Link = WorkerLink<ToWorker, FromWorker>;

// 主进程部分使用的调用端
export interface OcrPort {
  readonly fault: string | null;   // 线程不能用的原因；能用时为 null
  readonly crashed: boolean;       // 线程在运行库加载好之后出错或退出了：换一个新的线程能再用
  // 识别一张位图里的文字，enhance 指定线程识别前对位图执行的处理项。位图的像素转移给线程，此后传入的 bitmap 不可再用，
  // 成功时结果里交回同一份像素。signal 中止时这一次作废并按 signal 的原因失败；模型加载不了、识别出错、线程不能用时也失败
  read(bitmap: Bitmap, reader: Reader, enhance: Enhance, signal: AbortSignal): Promise<Seen>;
  unload(): Promise<void>;         // 令线程释放已加载的模型；释放完成(或线程已不可用)后返回
  stop(): Promise<void>;           // 停止线程：进行中的各次返回失败，线程释放模型和运行库后退出；线程退出后返回
}

interface Waiting {
  resolve(seen: Seen): void;
  reject(reason: unknown): void;
}

// changed：fault 变了；closeMs：停掉时等线程自己退出最多多少毫秒
export function connect(link: Link, log: MainContext['log'], changed: () => void, closeMs = CLOSE_MS): OcrPort {
  const jobs = new Map<number, Waiting>();   // 进行中的识别：编号 → 等待结果的一方
  const unloads: (() => void)[] = [];        // 等待线程释放模型的回调
  let next = 0;                              // 最近用掉的编号
  let fault: string | null = null;
  let crashed = false;
  const life = workerStop(link, {
    close: { kind: 'close' }, ms: closeMs, name: 'recognition', log,
    down(error) {
      if (fault === null && !life.stopped) crashed = true;
      fail(`recognition thread stopped: ${error ?? 'it exited'}`);
    },
  });

  // 进行中的各次返回失败，等待释放模型的调用直接结束
  const drop = (text: string): void => {
    for (const job of jobs.values()) job.reject(new Error(text));
    jobs.clear();
    for (const done of unloads.splice(0)) done();
  };

  // 线程不可用；主动停止之后不算
  const fail = (text: string): void => {
    if (fault !== null || life.stopped) return;
    fault = text;
    log(text, 'error');
    drop(text);
    changed();
  };

  link.onMessage(m => {
    if (m.kind === 'ready') log(`onnxruntime ${m.version} loaded`);
    else if (m.kind === 'broken') fail(`cannot load onnxruntime: ${m.error}`);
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
    get fault() { return fault; },
    get crashed() { return crashed; },
    read(bitmap, reader, enhance, signal) {
      if (fault !== null) return Promise.reject(new Error(fault));
      if (life.stopped) return Promise.reject(new Error('recognition thread stopped'));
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
        link.post({ kind: 'read', job, bitmap, reader, enhance }, transferOf(bitmap));
      });
    },
    unload() {
      if (fault !== null || life.stopped) return Promise.resolve();
      return new Promise<void>(resolve => {
        unloads.push(resolve);
        link.post({ kind: 'unload' });
      });
    },
    stop() {
      if (!life.stopped) drop('recognition thread stopped');
      return life.stop(fault === null);
    },
  };
}
