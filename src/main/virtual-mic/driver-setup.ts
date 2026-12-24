// 以不显示窗口的方式安装、卸载虚拟麦克风的驱动：程序附带 --virtual-mic-driver=install 或 =uninstall 启动时仅执行此项操作，完成后以结果作为退出码退出。
// 安装程序对每个用户以此方式启动程序安装驱动一次(首次安装，或首次更新到带有此项操作的版本)，卸载程序在卸载前以此方式启动程序卸载驱动。
// 不导入 electron。

import type { MicBackend } from './backend.ts';

const SWITCH = '--virtual-mic-driver=';

// 对驱动执行的操作
export type DriverAction = 'install' | 'uninstall';

// 退出码：done 已完成；cancelled 确认窗口中未选择「是」；failed 出错；skipped 无需执行(无驱动可用，程序未附带驱动包，
// 安装时驱动已安装，卸载时驱动未安装)
export const EXIT = { done: 0, cancelled: 1, failed: 2, skipped: 3 } as const;

// 命令行中指定的操作；未附带该开关或值无法识别时为 null
export function setupAction(argv: readonly string[]): DriverAction | null {
  const value = argv.find(a => a.startsWith(SWITCH))?.slice(SWITCH.length);
  return value === 'install' || value === 'uninstall' ? value : null;
}

// 经后端执行 action，返回退出码
export async function runDriverSetup(action: DriverAction, backend: Pick<MicBackend, 'driver' | 'install' | 'uninstall'>): Promise<number> {
  if (!backend.driver?.included) return EXIT.skipped;
  const outcome = await (action === 'install' ? backend.install('install') : backend.uninstall());
  if (outcome.kind === 'done') return EXIT.done;
  if (outcome.kind === 'cancelled') return EXIT.cancelled;
  return outcome.step === 'check' ? EXIT.skipped : EXIT.failed;
}
