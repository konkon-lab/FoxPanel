// 选用的那一家(设置里 role: provider 那一项的组件 id，空 = 没选)接上没有：在全部提供方的名单里、发布了状态才算。
// 接上时调 serve 登记自己的远程服务，没接上时撤掉那个登记；撤掉之前调 stopped。

import type { MainContext, Serving } from '@konkon-lab/foxpanel-sdk';

// 加载之后过这么久(毫秒)选用的那一家一直没接上，就往运行日志记一行：加载时名单是空的，要等宿主送来；那一家也可能排在后面加载
export const SETTLE_MS = 5000;

export interface ChosenOptions<S> {
  service: string;      // 选用的是哪个服务，日志里用
  // 订阅着全部提供方的把手(只用这两个成员)
  every: { readonly list: readonly { component: string; state: unknown }[]; watch(fn: () => void): unknown };
  provider: string;     // 选用的那一家的组件 id，空 = 没选
  serve(): Serving<S>;  // 登记自己的远程服务
  stopped?(): void;     // 那一家由接上变成没接上，登记还没撤掉
}

export interface Chosen<S> {
  running(): boolean;             // 选用的那一家接上了没有；没接上时不换成别的
  serving(): Serving<S> | null;   // 自己的登记；没登记时为 null
}

// 跟着选用的那一家登记和撤掉：名单变了时再看一遍，已经是那样时不动。
// 日志：接上 using <id>；由接上变成没接上 <id> stopped；没选 no <service> is selected；
// 选了但加载之后 SETTLE_MS 里一直没接上 <id> is not running(一次加载最多记一次，其间组件卸载了不记)
export function followChosen<S>(ctx: MainContext, opts: ChosenOptions<S>): Chosen<S> {
  const { service, every, provider } = opts;
  let serving: Serving<S> | null = null;
  let seen = false;   // 这次加载里接上过

  const running = (): boolean => provider !== '' && every.list.some(p => p.component === provider && p.state !== null);

  const follow = (): void => {
    const on = running();
    if (on === (serving !== null)) return;
    if (on) {
      seen = true;
      serving = opts.serve();
      ctx.log(`using ${provider}`);
    } else {
      opts.stopped?.();
      serving?.close();
      serving = null;
      ctx.log(`${provider} stopped`, 'warn');
    }
  };

  if (!provider) ctx.log(`no ${service} is selected`, 'warn');
  every.watch(follow);
  follow();
  if (provider && !seen) {
    const timer = setTimeout(() => { if (!seen) ctx.log(`${provider} is not running`, 'warn'); }, SETTLE_MS);
    timer.unref();
    ctx.effect(() => () => clearTimeout(timer));
  }
  return { running, serving: () => serving };
}
