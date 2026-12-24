// 测试的辅助模块：主窗口组件的 ctx 中保存组件数据、写日志、登记清理函数的部分。
import { nextTick } from 'vue';
import type { WindowContext, WindowServices } from '@konkon-lab/foxpanel-sdk';
import type { Parts } from './component-context.ts';

interface Stored {
  data: Map<string, unknown>;   // 组件数据
  logs: string[];               // [级别] 文字
}

export interface WindowRig extends Stored {
  ctx: WindowContext;
  dispose: () => void;          // 卸载组件
}

// 保存组件数据和写日志的两项服务。data 是已保存的组件数据；fail 是失败的操作
export function storedParts(data = new Map<string, unknown>(), fail?: 'get' | 'set'): Stored & { parts: Parts<WindowServices> } {
  const logs: string[] = [];
  const parts: Parts<WindowServices> = {
    storage: {
      get: key => (fail === 'get' ? Promise.reject(new Error('busy')) : Promise.resolve(data.get(key) ?? null)),
      set: (key, value) => {
        if (fail === 'set') return Promise.reject(new Error('full'));
        data.set(key, value);
        return Promise.resolve();
      },
      delete: () => Promise.resolve(),
    },
    log: (text, level = 'info') => { logs.push(`[${level}] ${text}`); },
  };
  return { parts, data, logs };
}

export function windowRig(saved?: Map<string, unknown>, fail?: 'get' | 'set'): WindowRig {
  const undo: (() => void)[] = [];
  const { parts, data, logs } = storedParts(saved, fail);
  const ctx = { ...parts, effect: (fn: () => () => void) => { undo.push(fn()); } };
  return { ctx: ctx as unknown as WindowContext, data, logs, dispose: () => { for (const f of undo.splice(0)) f(); } };
}

// 等监听和保存的 promise 都处理完
export async function settle(): Promise<void> {
  await nextTick();
  await new Promise<void>(r => setImmediate(r));
}
