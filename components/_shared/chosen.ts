// 所选提供方(设置里 role: provider 那一项的组件 id，空 = 未选)是否可用：须为该服务生效的提供方且已发布状态。
// 可用时调用 serve 登记自己的远程服务，不可用时注销该登记；注销前调用 stopped。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';

// 加载后超过此时长(毫秒)所选提供方仍不可用时写入一条运行日志：加载时尚无生效的提供方，需等待宿主推送；提供方也可能较晚加载
export const SETTLE_MS = 5000;

// 自己的登记：仅要求能注销
export interface Registration {
  close(): void;
}

export interface ChosenOptions<R extends Registration> {
  service: string;      // 选用的是哪个服务，日志里用
  // 使用生效的提供方的把手(只用这三个成员)
  remote: { readonly provider: string | null; readonly state: unknown; watch(fn: () => void): unknown };
  provider: string;     // 所选提供方的组件 id，空 = 未选择
  serve(): R;           // 登记自己的远程服务
  stopped?(): void;     // 所选提供方由可用变为不可用，登记尚未注销
}

export interface Chosen<R extends Registration> {
  running(): boolean;    // 所选提供方是否可用；生效的是其他提供方时为假
  serving(): R | null;   // 自己的登记；没登记时为 null
}

// 随所选提供方的可用性登记或注销：生效的提供方或其状态变化时重新判断，可用与否未变时不处理。
// 生效的提供方与设置里的不同只出现在改选之后、本组件以新设置重载之前，此时按不可用处理。
// 日志：可用时 using <id>；由可用变为不可用时 <id> stopped；未选择时 no <service> is selected；
// 已选择但加载后 SETTLE_MS 内始终不可用时记录 <id> is not running(每次加载至多记录一次，其间组件卸载则不记录)
export function followChosen<R extends Registration>(ctx: MainContext, opts: ChosenOptions<R>): Chosen<R> {
  const { service, remote, provider } = opts;
  let serving: R | null = null;
  let seen = false;   // 本次加载期间曾可用

  const running = (): boolean => provider !== '' && remote.provider === provider && remote.state !== null;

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
  remote.watch(follow);
  follow();
  if (provider && !seen) {
    const timer = setTimeout(() => { if (!seen) ctx.log(`${provider} is not running`, 'warn'); }, SETTLE_MS);
    timer.unref();
    ctx.effect(() => () => clearTimeout(timer));
  }
  return { running, serving: () => serving };
}
