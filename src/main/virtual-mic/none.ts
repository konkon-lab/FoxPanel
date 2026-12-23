// 无驱动可用时的后端：系统中不存在任何虚拟麦克风，程序不附带驱动的安装包。

import type { MicBackend } from './backend.ts';

export function noBackend(): MicBackend {
  return {
    included: false,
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
