// 所选提供方(设置里 role: provider 那一项的组件 id，空 = 未选)是否可用：须在全部提供方名单中且已发布状态。
// 可用时调用 serve 登记自己的远程服务，不可用时注销该登记；注销前调用 stopped。

import type { MainContext, Serving } from '@konkon-lab/foxpanel-sdk';

// 加载后超过此时长(毫秒)所选提供方仍不可用时写入一条运行日志：加载时名单为空，需等待宿主推送；提供方也可能较晚加载
export const SETTLE_MS = 5000;

export interface ChosenOptions<S> {
  service: string;      // 选用的是哪个服务，日志里用
  // 订阅着全部提供方的把手(只用这两个成员)
  every: { readonly list: readonly { component: string; state: unknown }[]; watch(fn: () => void): unknown };
  provider: string;     // 所选提供方的组件 id，空 = 未选择
  serve(): Serving<S>;  // 登记自己的远程服务
  stopped?(): void;     // 所选提供方由可用变为不可用，登记尚未注销
}

export interface Chosen<S> {
  running(): boolean;             // 所选提供方是否可用；不可用时不改用其他提供方
  serving(): Serving<S> | null;   // 自己的登记；没登记时为 null
}

// 随所选提供方的可用性登记或注销：名单变化时重新判断，状态未变时不处理。
// 日志：可用时 using <id>；由可用变为不可用时 <id> stopped；未选择时 no <service> is selected；
// 已选择但加载后 SETTLE_MS 内始终不可用时记录 <id> is not running(每次加载至多记录一次，其间组件卸载则不记录)
export function followChosen<S>(ctx: MainContext, opts: ChosenOptions<S>): Chosen<S> {
  const { service, every, provider } = opts;
  let serving: Serving<S> | null = null;
  let seen = false;   // 本次加载期间曾可用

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
