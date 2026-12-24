// 组件的主进程部分和它的工作线程之间的连接，以及线程的停止过程。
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

// 停止线程的方式和线程出错、退出时的通知
export interface StopOptions<Out> {
  close: Out;                             // 发给线程的关闭请求：线程收到后释放占用的内容并自行退出
  ms: number;                             // 等待线程自行退出的最长时间(毫秒)
  name: string;                           // 日志中的线程名
  log: MainContext['log'];
  down(error: string | null): void;       // 线程出错(error 是原因)或退出(null)
}

// 一个工作线程的停止过程
export interface WorkerStop {
  readonly stopped: boolean;              // 已由本端主动停止
  // 停止线程，线程退出后完成；重复调用返回同一个 promise。发送关闭请求并等待线程自行退出，超过时限仍未退出时终止；
  // 此前已出错或退出的线程不处理关闭请求，直接终止
  stop(): Promise<void>;
}

// 等线程退出等到了时限
const LATE = Symbol('late');

// 管理一个线程的停止；连接的 onDown 由它订阅，线程出错和退出经 options.down 转告
export function workerStop<Out, In>(link: WorkerLink<Out, In>, options: StopOptions<Out>): WorkerStop {
  const { close, ms, name, log, down } = options;
  let stopping: Promise<void> | null = null;
  let gone = false;   // 线程已出错或退出
  let ended = (_error: string | null): void => {};
  // 线程出错或退出时完成，值是出错的原因(正常退出为 null)
  const exited = new Promise<string | null>(resolve => { ended = resolve; });
  link.onDown(error => {
    gone = true;
    ended(error);
    down(error);
  });

  const leave = async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<typeof LATE>(resolve => { timer = setTimeout(() => resolve(LATE), ms); });
    const end = await Promise.race([exited, late]);
    clearTimeout(timer);
    if (end === LATE) {
      log(`the ${name} thread did not exit in ${ms} ms, terminating it`, 'warn');
      await link.close();
    } else if (end !== null) log(`the ${name} thread failed while closing: ${end}`, 'warn');
  };

  const life = {
    stopped: false,
    stop(): Promise<void> {
      if (stopping) return stopping;
      life.stopped = true;
      if (gone) return stopping = link.close();
      link.post(close);
      return stopping = leave();
    },
  };
  return life;
}
