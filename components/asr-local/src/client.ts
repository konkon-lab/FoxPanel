// 工作线程的调用端：每次识别起一个编号，把音频、结束、取消发给线程，线程返回的结果交给对应识别的 hearing。
// 模型加载不了、线程出错或退出之后，尚未返回全部结果的识别和之后开始的识别均按失败返回。

import { Worker } from 'node:worker_threads';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { NOT_LISTENING, type Hearing, type Listening } from '../../_shared/recognition.ts';
import type { FromWorker, Setup, ToWorker } from './protocol.ts';

// 和工作线程之间的连接(测试里用假的)
export interface Link {
  post(m: ToWorker): void;
  onMessage(fn: (m: FromWorker) => void): void;
  onDown(fn: (reason: string) => void): void;   // 线程出错或退出
  close(): Promise<void>;                       // 终止线程；线程退出后返回
}

// 主进程部分使用的一端
export interface EnginePort {
  listen(hearing: Hearing): Listening;
  stop(): Promise<void>;   // 终止线程；线程退出后返回
}

// 起工作线程；file 是 worker.js 的路径
export function workerLink(file: string, setup: Setup): Link {
  const worker = new Worker(file, { workerData: setup });
  return {
    post: m => worker.postMessage(m),
    onMessage: fn => { worker.on('message', fn); },
    onDown(fn) {
      worker.on('error', (e: Error) => fn(e.message));
      worker.on('exit', () => fn('worker exited'));
    },
    close: async () => { await worker.terminate(); },
  };
}

export function connect(link: Link, log: MainContext['log']): EnginePort {
  const hearings = new Map<number, Hearing>();   // 还可能出结果的各次：编号 → hearing
  let next = 0;                                 // 最近用掉的编号
  let down = false;                              // 线程不能用了
  let stopped = false;                           // 已主动关闭

  // 线程不可用：尚未返回全部结果的识别按失败返回
  const fail = (text: string): void => {
    if (down || stopped) return;
    down = true;
    log(text, 'error');
    for (const hearing of hearings.values()) hearing.failed();
    hearings.clear();
  };

  link.onMessage(m => {
    if (m.kind === 'ready') log(`models loaded in ${m.ms} ms`);
    else if (m.kind === 'broken') fail(`cannot load models: ${m.error}`);
    else if (m.kind === 'done') hearings.delete(m.run);
    else hearings.get(m.run)?.text(m.text, m.final);
  });
  link.onDown(reason => fail(`recognition thread stopped: ${reason}`));

  return {
    listen(hearing) {
      if (down) {
        hearing.failed();
        return NOT_LISTENING;
      }
      const run = ++next;
      hearings.set(run, hearing);
      link.post({ kind: 'begin', run });
      return {
        audio: pcm => { if (!down) link.post({ kind: 'audio', run, pcm }); },
        end: () => { if (!down) link.post({ kind: 'end', run }); },
        cancel() {
          hearings.delete(run);
          if (!down) link.post({ kind: 'cancel', run });
        },
      };
    },
    stop() {
      stopped = true;
      return link.close();
    },
  };
}
