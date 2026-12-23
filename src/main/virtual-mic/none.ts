// 无驱动可用时的后端：不存在任何虚拟麦克风，也不提供安装。

import type { MicBackend } from './backend.ts';

export function noBackend(): MicBackend {
  return {
    driver: null,
    readsCapture: false,
    name: () => '',
    scan: () => [],
    open: () => null,
    close: () => undefined,
    service: () => undefined,
    resetGain: () => false,
    install: () => Promise.resolve({ kind: 'failed', step: 'unsupported', error: 'no driver is available', code: 0 }),
  };
}
