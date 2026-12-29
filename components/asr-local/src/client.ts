// 工作线程的调用端：每次识别起一个编号，把音频、结束、取消发给线程，线程返回的结果交给对应识别的 hearing。
// 模型加载不了、线程出错或退出之后，尚未返回全部结果的识别和之后开始的识别均按失败返回。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { NOT_LISTENING, type Hearing, type Listening } from '../../_shared/recognition.ts';
import { type WorkerLink, workerStop } from '../../_shared/worker-link.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

// 停止时等待线程自行退出的最长时间(毫秒)：线程加载完模型后才处理关闭请求，取值长于从机械硬盘加载最大一档模型的时间
export const CLOSE_MS = 60_000;

// 和工作线程之间的连接(测试里用假的)
export type Link = WorkerLink<ToWorker, FromWorker>;

// 主进程部分使用的一端
export interface EnginePort {
  readonly fault: string | null;   // 线程不可用的原因；可用时为 null
  listen(hearing: Hearing): Listening;
  drop(): void;            // 令尚未返回全部结果的识别按失败返回；停用线程而组件仍在运行时于 stop 之前调用
  stop(): Promise<void>;   // 令线程退出(正在加载模型时等待加载完成)；线程退出后返回
}

// changed 在线程变为不可用时调用
export function connect(link: Link, log: MainContext['log'], changed: () => void): EnginePort {
  const hearings = new Map<number, Hearing>();   // 还可能出结果的各次：编号 → hearing
  const ending = new Map<number, () => void>();  // 已结束、线程尚未处理完的各次：编号 → 处理完时调用
  let next = 0;                                 // 最近用掉的编号

  // 第 run 次不再有结果
  const settle = (run: number): void => {
    hearings.delete(run);
    ending.get(run)?.();
    ending.delete(run);
  };
  let fault: string | null = null;               // 线程不可用的原因
  // 停止时线程处理完当前的加载或解码后自行退出
  const life = workerStop(link, {
    close: { kind: 'close' }, ms: CLOSE_MS, name: 'recognition', log,
    down: error => fail(`recognition thread stopped: ${error ?? 'it exited'}`),
  });

  const drop = (): void => {
    for (const [run, hearing] of [...hearings]) {
      hearing.failed();
      settle(run);
    }
  };
  // 线程不可用：尚未返回全部结果的识别按失败返回；主动停止之后不算
  const fail = (text: string): void => {
    if (fault !== null || life.stopped) return;
    fault = text;
    log(text, 'error');
    drop();
    changed();
  };

  link.onMessage(m => {
    if (m.kind === 'ready') log(`models loaded in ${m.ms} ms`);
    else if (m.kind === 'broken') fail(`cannot load models: ${m.error}`);
    else if (m.kind === 'done') settle(m.run);
    else hearings.get(m.run)?.text(m.text, m.final);
  });

  return {
    get fault() { return fault; },
    listen(hearing) {
      if (fault !== null) {
        hearing.failed();
        return NOT_LISTENING;
      }
      const run = ++next;
      hearings.set(run, hearing);
      link.post({ kind: 'begin', run });
      return {
        audio: pcm => { if (fault === null) link.post({ kind: 'audio', run, pcm }); },
        // 线程处理完本次识别(结果已全部返回)时完成
        end() {
          if (fault !== null || !hearings.has(run)) return undefined;
          link.post({ kind: 'end', run });
          return new Promise<void>(resolve => { ending.set(run, resolve); });
        },
        cancel() {
          settle(run);
          if (fault === null && !life.stopped) link.post({ kind: 'cancel', run });
        },
      };
    },
    drop,
    stop: () => life.stop(),
  };
}
