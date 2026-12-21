// 没有驱动可用时的后端：系统里一支虚拟麦克风都没有，程序不带驱动的安装包。

import type { MicBackend } from './backend.ts';

export function noBackend(): MicBackend {
  return {
    included: false,
    readsCapture: false,
    name: () => '',
    scan: () => [],
    open: () => null,
    close: () => undefined,
    resetGain: () => false,
    install: () => Promise.resolve({ kind: 'failed', step: 'install', error: 'no driver is available', code: 0 }),
  };
}
