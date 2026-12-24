// 测试的辅助模块：主窗口组件的 ctx 中保存组件数据、写日志、登记清理函数的部分。
import { nextTick } from 'vue';
import type { StorageService, WindowContext } from '@konkon-lab/foxpanel-sdk';

export interface WindowRig {
  ctx: WindowContext;
  data: Map<string, unknown>;   // 组件数据
  logs: string[];               // [级别] 文字
  dispose: () => void;          // 卸载组件
}

// data 是已保存的组件数据；fail 是失败的操作
export function windowRig(data = new Map<string, unknown>(), fail?: 'get' | 'set'): WindowRig {
  const logs: string[] = [];
  const undo: (() => void)[] = [];
  const storage: StorageService = {
    get: key => (fail === 'get' ? Promise.reject(new Error('busy')) : Promise.resolve((data.get(key) ?? null) as never)),
    set: (key, value) => {
      if (fail === 'set') return Promise.reject(new Error('full'));
      data.set(key, value);
      return Promise.resolve();
    },
    delete: () => Promise.resolve(),
  };
  const ctx = {
    storage,
    log: (text: string, level?: string) => { logs.push(`[${level ?? 'info'}] ${text}`); },
    effect: (fn: () => () => void) => { undo.push(fn()); },
  };
  return { ctx: ctx as unknown as WindowContext, data, logs, dispose: () => { for (const f of undo.splice(0)) f(); } };
}

// 等监听和保存的 promise 都处理完
export async function settle(): Promise<void> {
  await nextTick();
  await new Promise<void>(r => setImmediate(r));
}
