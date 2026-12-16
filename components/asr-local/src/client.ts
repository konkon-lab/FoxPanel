// 工作线程的调用端：每次识别起一个编号，把音频、结束、取消发给线程，线程返回的结果交给对应识别的 hearing。
// 模型加载不了、线程出错或退出之后，尚未返回全部结果的识别和之后开始的识别均按失败返回。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { NOT_LISTENING, type Hearing, type Listening } from '../../_shared/recognition.ts';
import { leave, type WorkerLink } from '../../_shared/worker-link.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

// 停止时等待线程自行退出的最长时间(毫秒)：线程加载完模型后才处理关闭请求，取值长于从机械硬盘加载最大一档模型的时间
export const CLOSE_MS = 60_000;

// 和工作线程之间的连接(测试里用假的)
export type Link = WorkerLink<ToWorker, FromWorker>;

// 主进程部分使用的一端
export interface EnginePort {
  listen(hearing: Hearing): Listening;
  stop(): Promise<void>;   // 令线程退出(正在加载模型时等待加载完成)；线程退出后返回
}

export function connect(link: Link, log: MainContext['log'], closeMs = CLOSE_MS): EnginePort {
  const hearings = new Map<number, Hearing>();   // 还可能出结果的各次：编号 → hearing
  let next = 0;                                 // 最近用掉的编号
  let down = false;                              // 线程不能用了
  let stopped = false;                           // 已主动关闭
  let stopping: Promise<void> | null = null;     // 停止过程，线程退出后完成
  let gone = (_error: string | null): void => {};
  // 线程出错或退出时完成，值是出错的原因(正常退出是 null)
  const exited = new Promise<string | null>(resolve => { gone = resolve; });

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
  link.onDown(error => {
    gone(error);
    fail(`recognition thread stopped: ${error ?? 'it exited'}`);
  });

  // 线程不可用时直接终止；否则请求关闭，线程处理完当前的加载或解码后自行退出
  const shut = async (): Promise<void> => {
    stopped = true;
    if (down) return link.close();
    link.post({ kind: 'close' });
    await leave(link, exited, closeMs, log);
  };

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
    stop: () => (stopping ??= shut()),
  };
}
