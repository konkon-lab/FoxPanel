// 随一个条件登记和撤销：条件成立时登记，不成立时撤销。

import type { Registration } from '../../_shared/chosen.ts';

export interface GateOptions {
  ready(): boolean | null;           // 条件是否成立；null = 尚不知道，按不成立处理
  watch(fn: () => void): () => void; // 条件可能变化时回调；返回取消函数
  open(): Registration;              // 登记
  closed(): void;                    // 得知条件不成立(登记已撤销)；连续不成立期间仅调用一次
}

// close 撤销登记并停止跟随条件
export function gatedServing(opts: GateOptions): Registration {
  let real: Registration | null = null;
  let told = false;   // 本次不成立已调用过 closed

  const follow = (): void => {
    const ready = opts.ready();
    if (ready === true && !real) {
      real = opts.open();
      told = false;
    } else if (ready !== true && real) {
      real.close();
      real = null;
    }
    if (ready === false && !told) {
      told = true;
      opts.closed();
    }
  };

  const unwatch = opts.watch(follow);
  follow();

  return {
    close() {
      unwatch();
      real?.close();
      real = null;
    },
  };
}
