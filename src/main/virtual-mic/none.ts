// 无驱动可用时的后端：不存在任何虚拟麦克风，也不提供安装和卸载。

import type { InstallOutcome, MicBackend } from './backend.ts';

export function noBackend(): MicBackend {
  const unsupported = (): Promise<InstallOutcome> => Promise.resolve({ kind: 'failed', step: 'unsupported', error: 'no driver is available', code: 0 });
  return {
    driver: null,
    readsCapture: false,
    name: () => '',
    scan: () => [],
    open: () => null,
    close: () => undefined,
    service: () => undefined,
    resetGain: () => false,
    install: unsupported,
    uninstall: unsupported,
  };
}
