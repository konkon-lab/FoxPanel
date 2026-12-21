// 随一个条件登记和撤销的远程服务登记：条件成立时登记，不成立时撤销，对外是同一个把手。

import type { Serving } from '@konkon-lab/foxpanel-sdk';

export interface GateOptions<S> {
  ready(): boolean | null;           // 条件是否成立；null = 尚不知道，按不成立处理
  watch(fn: () => void): () => void; // 条件可能变化时回调；返回取消函数
  open(): Serving<S>;                // 登记
  closed(): void;                    // 得知条件不成立(登记已撤销)；连续不成立期间仅调用一次
}

// 把手的 active、used 取自当前的登记，没有登记时为 false；close 之后条件变化不处理
export function gatedServing<S>(opts: GateOptions<S>): Serving<S> {
  let real: Serving<S> | null = null;
  let active = false;
  let used = false;
  let told = false;   // 本次不成立已调用过 closed
  const actives = new Set<(active: boolean) => void>();
  const useds = new Set<(used: boolean) => void>();

  // active、used 与上次通知的值不同时回调
  const notify = (): void => {
    const a = real?.active ?? false;
    const u = real?.used ?? false;
    if (a !== active) {
      active = a;
      for (const fn of [...actives]) fn(a);
    }
    if (u !== used) {
      used = u;
      for (const fn of [...useds]) fn(u);
    }
  };

  const follow = (): void => {
    const ready = opts.ready();
    if (ready === true && !real) {
      real = opts.open();
      real.watch(notify);
      real.watchUsed(notify);
      told = false;
    } else if (ready !== true && real) {
      real.close();
      real = null;
    }
    if (ready === false && !told) {
      told = true;
      opts.closed();
    }
    notify();
  };

  const unwatch = opts.watch(follow);
  follow();

  return {
    get active() { return active; },
    get used() { return used; },
    watch(fn) {
      actives.add(fn);
      return () => { actives.delete(fn); };
    },
    watchUsed(fn) {
      useds.add(fn);
      return () => { useds.delete(fn); };
    },
    publish(state) { real?.publish(state); },
    close() {
      unwatch();
      real?.close();
      real = null;
      notify();
      actives.clear();
      useds.clear();
    },
  };
}
