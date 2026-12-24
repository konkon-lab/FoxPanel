// 测试的辅助模块：交给 loadWindow(component-context.ts)的保存组件数据、写日志的两项服务。
import { nextTick } from 'vue';
import type { WindowServices } from '@konkon-lab/foxpanel-sdk';
import type { Parts } from './component-context.ts';

interface Stored {
  data: Map<string, unknown>;   // 组件数据
  logs: string[];               // [级别] 文字
}

// data 是已保存的组件数据；fail 是失败的操作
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

// 等监听和保存的 promise 都处理完
export async function settle(): Promise<void> {
  await nextTick();
  await new Promise<void>(r => setImmediate(r));
}
