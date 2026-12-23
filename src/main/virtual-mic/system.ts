// 本机的虚拟麦克风后端：Windows 上为 VB-CABLE，其他系统上无驱动。不导入 electron。

import fs from 'node:fs';
import path from 'node:path';
import type { Log } from '../../shared/types.ts';
import type { MicBackend } from './backend.ts';
import { cableBackend, cablePresent, cableSystem, isCableInterface } from './cable.ts';
import { type CableInstallRun, installCable, SETUP_FILE, spawnHidden, systemRootOf, uninstallCable } from './cable-install.ts';
import { defaultEndpoints, keepDefaults, setDefaultEndpoint } from './defaults.ts';
import { noBackend } from './none.ts';

export interface SystemMicOptions {
  appDir: string;    // 程序目录，附带的 VB-CABLE 安装程序在其 vendor/vbcable 中
  owner(): bigint;   // 系统确认窗口的所有者(窗口的句柄)，无所有者时为 0
  setTimer(fn: () => void, ms: number): () => void;   // 过 ms 毫秒调 fn；返回取消函数
  log: Log;
}

export function systemMicBackend({ appDir, owner, setTimer, log }: SystemMicOptions): MicBackend {
  if (process.platform !== 'win32') return noBackend();
  const wait = (ms: number): Promise<void> => new Promise(resolve => { setTimer(resolve, ms); });
  const exe = path.join(appDir, 'vendor', 'vbcable', SETUP_FILE);
  const run = (): CableInstallRun => ({ systemRoot: systemRootOf(process.env['SystemRoot']), exe, hwnd: owner() });
  return cableBackend({
    included: fs.existsSync(exe),
    ...cableSystem,
    // 安装前后的默认播放设备、默认录音设备保持不变
    install: () => keepDefaults(
      () => installCable(run(), { spawn: spawnHidden, present: () => cablePresent(cableSystem.list), wait }),
      { read: defaultEndpoints, set: setDefaultEndpoint, taken: isCableInterface, wait, log },
    ),
    uninstall: () => uninstallCable(run(), { spawn: spawnHidden }),
  });
}
