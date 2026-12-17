// 组件的主进程部分和它的工作线程之间的连接，以及令线程自行退出的步骤。
// 线程中运行原生库时不可直接终止：库正在加载或运行时终止线程，整个组件进程可能随之崩溃，已加载的模型也不会释放。

import { type TransferListItem, Worker } from 'node:worker_threads';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';

// 和工作线程之间的连接；Out 是发给线程的消息，In 是线程发来的消息
export interface WorkerLink<Out, In> {
  post(m: Out, transfer?: readonly TransferListItem[]): void;   // transfer 里的缓冲区转移给线程，不复制；转移后在本线程不可再用
  onMessage(fn: (m: In) => void): void;
  onDown(fn: (error: string | null) => void): void;   // 线程出错(error 是原因)或退出(null)
  close(): Promise<void>;                             // 终止线程，其中已加载的模型和运行库不释放；线程退出后返回
}

// 起工作线程；file 是 worker.js 的路径，setup 是线程启动时获得的参数
export function workerLink<Out, In>(file: string, setup: unknown): WorkerLink<Out, In> {
  const worker = new Worker(file, { workerData: setup });
  return {
    post: (m, transfer) => worker.postMessage(m, transfer),
    onMessage: fn => { worker.on('message', fn); },
    onDown(fn) {
      worker.on('error', (e: Error) => fn(e.message));
      worker.on('exit', () => fn(null));
    },
    close: async () => { await worker.terminate(); },
  };
}

// 等线程退出等到了时限
const LATE = Symbol('late');

// 已发送关闭请求后等待线程自行退出，超过 ms 毫秒仍未退出时终止线程。down 在线程出错或退出时完成，值是出错的原因(正常退出为 null)
export async function leave(link: Pick<WorkerLink<never, never>, 'close'>, down: Promise<string | null>, ms: number, log: MainContext['log']): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>(resolve => { timer = setTimeout(() => resolve(LATE), ms); });
  const end = await Promise.race([down, late]);
  clearTimeout(timer);
  if (end === LATE) {
    log(`the recognition thread did not exit in ${ms} ms, terminating it`, 'warn');
    await link.close();
  } else if (end !== null) log(`the recognition thread failed while closing: ${end}`, 'warn');
}
