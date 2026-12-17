// 页面一侧的组件状态(主窗口和面板页面共用)：每个组件一个响应式的值，宿主推来的变化写进去；
// 页面加载时取一次读得到的全部状态，取的期间推来的变化不被这一份盖掉。

import { shallowRef, type ShallowRef } from 'vue';
import { isObject } from './util.ts';

// 用到的两个页面接口
export interface StateSource {
  stateList(): Promise<unknown>;
  onState(fn: (id: string, value: unknown) => void): void;
}

export interface StateRefs {
  of(id: string): ShallowRef<unknown>;   // 组件 id 的状态；没有时为 null。同一个 id 总是同一个对象
  start(): Promise<void>;                // 登记接收变化，取一次当前的全部状态
}

export function stateRefs(source: StateSource): StateRefs {
  const refs = new Map<string, ShallowRef<unknown>>();
  let fresh: Set<string> | null = null;   // 取全部状态期间收到变化的组件 id；不在取的时候为 null
  const of = (id: string): ShallowRef<unknown> => {
    let ref = refs.get(id);
    if (!ref) refs.set(id, ref = shallowRef<unknown>(null));
    return ref;
  };
  return {
    of,
    async start() {
      const seen = new Set<string>();
      fresh = seen;
      source.onState((id, value) => {
        fresh?.add(id);
        of(id).value = value ?? null;
      });
      try {
        const list = await source.stateList();
        if (!isObject(list)) return;
        for (const [id, value] of Object.entries(list)) if (!seen.has(id)) of(id).value = value ?? null;
      } finally {
        fresh = null;
      }
    },
  };
}
