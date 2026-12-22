// 以不显示窗口的方式安装、卸载虚拟麦克风的驱动：程序附带 --virtual-mic-driver=install 或 =uninstall 启动时仅执行此项操作，完成后以结果作为退出码退出。
// 安装程序在全新安装时以此方式启动程序安装驱动，卸载程序在卸载前以此方式启动程序卸载驱动。不导入 electron。

import type { InstallOutcome } from './backend.ts';
import type { CableAction } from './cable-install.ts';

const SWITCH = '--virtual-mic-driver=';

// 退出码：done 已完成；cancelled 确认窗口中未选择「是」；failed 出错；skipped 无需执行(程序未附带驱动包，安装时驱动已安装，
// 卸载时驱动未安装)
export const EXIT = { done: 0, cancelled: 1, failed: 2, skipped: 3 } as const;

// 命令行中指定的操作；未附带该开关或值无法识别时为 null
export function setupAction(argv: readonly string[]): CableAction | null {
  const value = argv.find(a => a.startsWith(SWITCH))?.slice(SWITCH.length);
  return value === 'install' || value === 'uninstall' ? value : null;
}

export interface DriverSetupDeps {
  included: boolean;                      // 程序附带驱动的安装包
  install(): Promise<InstallOutcome>;     // 包含默认设备的保持
  uninstall(): Promise<InstallOutcome>;
}

// 执行 action，返回退出码
export async function runDriverSetup(action: CableAction, deps: DriverSetupDeps): Promise<number> {
  if (!deps.included) return EXIT.skipped;
  const outcome = await (action === 'install' ? deps.install() : deps.uninstall());
  if (outcome.kind === 'done') return EXIT.done;
  if (outcome.kind === 'cancelled') return EXIT.cancelled;
  return outcome.step === 'check' ? EXIT.skipped : EXIT.failed;
}
