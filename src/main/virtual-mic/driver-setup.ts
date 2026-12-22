// 不开窗口地装、卸虚拟麦克风的驱动：程序带 --virtual-mic-driver=install 或 =uninstall 启动时只做这一件事，做完以结果作退出码退出。
// 安装程序在全新安装时这样启动程序来装驱动，卸载程序在卸载前这样启动程序来卸驱动。
// 驱动是不是本程序装的记在数据文件夹的一个标记文件里：本程序装上的(这里或设置页)才在卸载时卸掉，用户自己装的不动。不导入 electron。

import fs from 'node:fs';
import path from 'node:path';
import type { InstallOutcome } from './backend.ts';
import type { CableAction } from './cable-install.ts';

const SWITCH = '--virtual-mic-driver=';
const MARKER_FILE = 'virtual-mic-driver.json';   // 数据文件夹里的标记文件：有它 = 系统里的驱动是本程序装的

// 退出码：done 做完了；cancelled 确认窗口里没选「是」；failed 出错；skipped 不用做(安装时驱动已经装着或程序没带驱动包，
// 卸载时驱动不是本程序装的或已经不在)
export const EXIT = { done: 0, cancelled: 1, failed: 2, skipped: 3 } as const;

// 命令行里要做的事；没带这个开关或值不认识时为 null
export function setupAction(argv: readonly string[]): CableAction | null {
  const value = argv.find(a => a.startsWith(SWITCH))?.slice(SWITCH.length);
  return value === 'install' || value === 'uninstall' ? value : null;
}

// 数据文件夹里的标记文件
export const markerFile = (dataDir: string): string => path.join(dataDir, MARKER_FILE);

// 系统里的驱动是不是本程序装的
export const isMarked = (file: string): boolean => fs.existsSync(file);

// 记下或抹掉「驱动是本程序装的」；写不了、删不掉时抛出
export function setMarked(file: string, on: boolean): void {
  if (on) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ driver: 'vb-cable' }));
  } else {
    fs.rmSync(file, { force: true });
  }
}

export interface DriverSetupDeps {
  included: boolean;                      // 程序带着驱动的安装包
  marked(): boolean;                      // 系统里的驱动是本程序装的
  mark(on: boolean): void;
  install(): Promise<InstallOutcome>;     // 默认设备的保持也在里面
  uninstall(): Promise<InstallOutcome>;
}

// 做 action，给出退出码。安装：装好了记下标记；驱动本来就装着时不记。卸载：只卸本程序装的，卸掉了或它已经不在时抹掉标记
export async function runDriverSetup(action: CableAction, deps: DriverSetupDeps): Promise<number> {
  if (!deps.included) return EXIT.skipped;
  if (action === 'uninstall' && !deps.marked()) return EXIT.skipped;
  const outcome = await (action === 'install' ? deps.install() : deps.uninstall());
  if (outcome.kind === 'cancelled') return EXIT.cancelled;
  if (outcome.kind === 'failed') {
    if (outcome.step !== 'check') return EXIT.failed;
    if (action === 'uninstall') deps.mark(false);
    return EXIT.skipped;
  }
  deps.mark(action === 'install');
  return EXIT.done;
}
