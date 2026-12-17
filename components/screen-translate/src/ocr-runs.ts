// 工作线程的消息处理端：识别、释放模型、关闭依次排队，前一项完成后执行下一项；已取消的识别不返回结果。
// 相邻两次识别所用模型组不同时，先释放前一组。识别出错时同样释放该组，下次重新加载：显卡设备丢失后，此前的会话不可再用。
// 关闭：排队中和进行中的识别均作废，执行时在线程内释放模型和运行库并返回 closed，随后线程退出，后续消息忽略。

import type { TransferListItem } from 'node:worker_threads';
import { errorText } from '../../_shared/util.ts';
import type { Nets } from './ocr-engine.ts';
import { readText } from './ocr-flow.ts';
import { type FromWorker, type Reader, type ToWorker, transferOf } from './ocr-protocol.ts';

type Task = Extract<ToWorker, { kind: 'read' | 'unload' | 'close' }>;

const same = (a: Reader, b: Reader): boolean => a.det === b.det && a.rec === b.rec && a.dict === b.dict;

// 让出线程一次：排着的消息(取消、关掉)先处理
const breathe = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });

// 返回处理一条消息的函数。post 发消息给主进程部分，transfer 里的缓冲区随之转移；exit 让线程退出：回了 closed 之后调一次
export function runsOf(nets: Nets, post: (m: FromWorker, transfer?: readonly TransferListItem[]) => void, exit: () => void): (m: ToWorker) => void {
  const queue: Task[] = [];
  const waiting = new Set<number>();     // 排着的和正在做的识别的编号
  const cancelled = new Set<number>();   // 其中取消了的
  let loaded: Reader | null = null;      // 当前已加载的模型组
  let busy = false;
  let closing = false;                   // 已收到关闭请求

  const read = async (task: Extract<Task, { kind: 'read' }>): Promise<void> => {
    const { job, reader } = task;
    if (cancelled.has(job)) return;
    try {
      if (loaded && !same(loaded, reader)) nets.unload();
      loaded = reader;
      const result = await readText(nets, task.bitmap, reader, task.enhance, async () => {
        await breathe();
        return !cancelled.has(job);
      });
      if (result && !cancelled.has(job)) post({ kind: 'lines', job, ...result, bitmap: task.bitmap }, transferOf(task.bitmap));
    } catch (e) {
      if (!cancelled.has(job)) post({ kind: 'failed', job, error: errorText(e) });
      nets.unload();
      loaded = null;
    }
  };

  const pump = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      for (let task = queue.shift(); task; task = queue.shift()) {
        if (task.kind === 'read') {
          await read(task);
          waiting.delete(task.job);
          cancelled.delete(task.job);
        } else if (task.kind === 'unload') {
          nets.unload();
          loaded = null;
          post({ kind: 'unloaded' });
        } else {
          let error: string | null = null;
          try {
            nets.close();
          } catch (e) {
            error = errorText(e);
          }
          post({ kind: 'closed', error });
          exit();
        }
      }
    } finally {
      busy = false;
    }
  };

  return m => {
    if (closing) return;
    if (m.kind === 'cancel') {
      if (waiting.has(m.job)) cancelled.add(m.job);
      return;
    }
    if (m.kind === 'read') waiting.add(m.job);
    if (m.kind === 'close') {
      closing = true;
      for (const job of waiting) cancelled.add(job);
    }
    queue.push(m);
    void pump();
  };
}
