// 输入法工作线程的调用端：请求按顺序一个个执行，返回线程的结果；停止之后、线程出错或退出后请求都以失败结束。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { type WorkerLink, type WorkerStop, workerStop } from '../../_shared/worker-link.ts';
import type { ImeMessage, ImeReply, ImeRequest, ImeResult, StateRequest, ToWorker } from './protocol.ts';
import type { DroppedWords } from './rime.ts';

// 停止时等待线程自行退出的最长时间(毫秒)：线程执行完当前的请求后才处理关闭请求，取值长于首次部署词库的时间
export const CLOSE_MS = 60_000;

// 线程已停止或退出后，请求失败的原因
const EXITED = '输入法线程已退出';

// 和工作线程之间的连接(测试里用假的)
export type Link = WorkerLink<ToWorker, ImeMessage>;

// 键盘服务使用的接口(测试中以模拟实现代替)
export interface ImePort {
  request(req: StateRequest): Promise<ImeResult>;
  importDict(dict: string, file: string): Promise<number>;   // 返回导入的条数，失败为 -1
  dropEmoji(): Promise<DroppedWords>;   // 从全部用户词库里删除含 emoji 的词
  onDown(fn: () => void): void;   // 线程意外终止(出错或自行退出)时通知一次，此后的请求均失败；主动停止时不通知
  stop(): Promise<void>;   // 令线程结束 rime 并退出(等待正在执行的请求完成)；线程退出后返回
}

export class ImeClient implements ImePort {
  private readonly link: Link;
  private readonly life: WorkerStop;
  private readonly pending = new Map<number, { resolve: (r: ImeMessage['ok']) => void; reject: (e: Error) => void }>();
  private nextId = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private dead: Error | null = null;   // 不再接受请求的原因(已停止、线程出错或退出)；有值时请求直接失败
  private notifyDown = (): void => undefined;

  constructor(link: Link, log: MainContext['log'], closeMs = CLOSE_MS) {
    this.link = link;
    link.onMessage(m => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error !== undefined) p.reject(new Error(m.error));
      else p.resolve(m.ok);
    });
    this.life = workerStop(link, {
      close: { kind: 'close' }, ms: closeMs, name: 'ime', log,
      // 出错即未捕获的异常(加载 koffi 失败、原生调用出错)，线程随之终止，出错之后还会再报一次退出；停止期间的出错由 workerStop 记日志
      down: error => {
        const unexpected = this.dead === null;
        if (unexpected) log(error === null ? 'ime worker exited unexpectedly' : `ime worker error: ${error}`, 'error');
        this.fail(new Error(error === null ? EXITED : `输入法线程出错：${error}`));
        if (unexpected) this.notifyDown();
      },
    });
  }

  onDown(fn: () => void): void {
    this.notifyDown = fn;
  }

  // 线程已终止：等待中的请求全部失败
  private fail(reason: Error): void {
    this.dead ??= reason;
    for (const p of this.pending.values()) p.reject(this.dead);
    this.pending.clear();
  }

  private send<R extends ImeRequest>(req: R): Promise<ImeReply<R>> {
    if (this.dead) return Promise.reject(this.dead);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      // 线程按请求的 kind 回对应的结果
      this.pending.set(id, { resolve: r => resolve(r as ImeReply<R>), reject });
      this.link.post({ kind: 'request', id, req });
    });
  }

  // 排在前面的请求完成(或失败)后再发
  private queue<R extends ImeRequest>(req: R): Promise<ImeReply<R>> {
    const run = (): Promise<ImeReply<R>> => this.send(req);
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }

  request(req: StateRequest): Promise<ImeResult> {
    return this.queue(req);
  }

  importDict(dict: string, file: string): Promise<number> {
    return this.queue({ kind: 'importDict', dict, file }).then(r => r.count);
  }

  dropEmoji(): Promise<DroppedWords> {
    return this.queue({ kind: 'dropEmoji' });
  }

  // 正在执行的请求仍取得结果；排队中和之后的请求以失败结束，不发给线程
  stop(): Promise<void> {
    this.dead ??= new Error(EXITED);
    return this.life.stop();
  }
}
