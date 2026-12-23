// 组件进程里各部分和宿主之间的连接：发消息、发要宿主回复的请求、调组件的代码(出错只记日志)。

import type { FromProcess } from '../shared/host-protocol.ts';
import { errorText } from '../shared/util.ts';

const STACK_MAX = 8192;   // 报给宿主的栈最多这么多个字符

export interface Link {
  post(m: FromProcess): void;                                    // 发给宿主
  ask(make: (req: number) => FromProcess): Promise<unknown>;     // 发一条要宿主回复(reply)的消息，等它的回复
  guard(id: string, what: string, fn: () => unknown): void;      // 调组件的代码：出错只记日志
  logError(id: string, what: string, e: unknown): void;          // 记一行出错日志：id 是出错的组件(空 = 宿主)，what 是当时在做的事
}

// 抛出的值的栈；不是 Error 时是空串
export function stackOf(e: unknown): string {
  return e instanceof Error && typeof e.stack === 'string' ? e.stack.slice(0, STACK_MAX) : '';
}

// 经 post 发消息的连接；reply 交来宿主对一次请求的回复(error 有值是失败)
export function createLink(post: (m: FromProcess) => void): Link & { reply(req: number, value: unknown, error?: string): void } {
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();   // 等宿主回复的请求
  let nextReq = 0;
  const logError = (id: string, what: string, e: unknown): void => {
    post({ t: 'exception', component: id, stack: stackOf(e) });
    post({ t: 'log', component: id, text: `${what}: ${errorText(e)}`, level: 'error' });
  };
  return {
    post,
    logError,
    ask: make => new Promise((resolve, reject) => {
      const req = ++nextReq;
      pending.set(req, { resolve, reject });
      post(make(req));
    }),
    guard(id, what, fn) {
      try {
        const r = fn();
        if (r instanceof Promise) r.catch((e: unknown) => logError(id, what, e));
      } catch (e) {
        logError(id, what, e);
      }
    },
    reply(req, value, error) {
      const p = pending.get(req);
      pending.delete(req);
      if (error !== undefined) p?.reject(new Error(error || '请求失败'));
      else p?.resolve(value);
    },
  };
}
