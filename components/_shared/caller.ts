// 只接受主进程组件调用的远程服务的登记：判断对整份实现统一进行，各方法不接收调用者。

import type { Caller, Served } from '@konkon-lab/foxpanel-sdk';

// 等待结果的调用并非来自主进程组件时返回的错误
export const PROCESS_ONLY = '仅接受主进程组件的调用';

type Method = (...args: unknown[]) => unknown;

// 把 impl 包成远程服务的实现：主进程组件的调用把调用者之后的参数交给同名方法；
// 页面(面板、画布、媒体)的调用不执行——pages 为 ignore 时返回 undefined，为 refuse 时抛出 PROCESS_ONLY
export function processOnly<M>(impl: { [K in keyof M]: Method }, pages: 'ignore' | 'refuse'): Served<M> {
  const guard = (method: Method) => (caller: Caller, ...args: unknown[]): unknown => {
    if (caller.where === 'process') return method(...args);
    if (pages === 'refuse') throw new Error(PROCESS_ONLY);
    return undefined;
  };
  return Object.fromEntries(Object.entries<Method>(impl).map(([name, method]) => [name, guard(method)])) as Served<M>;
}
