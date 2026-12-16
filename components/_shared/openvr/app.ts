// 将本进程标识为 SteamVR 应用清单中的应用：各组件与显示方为同一可执行文件，标识后 SteamVR 才按各自的应用键区分动作清单和绑定。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Tables } from './protos.ts';

// 连接时给的选项
export interface AppOptions {
  appManifest: string;      // SteamVR 应用清单的路径
  appKey: string;           // 清单中该应用的键
  actionManifest: string;   // 动作清单(actions.json)的路径
  log(text: string, level?: LogLevel): void;
}

// 临时登记应用清单(仅在 SteamVR 本次运行期间有效)，将本进程标识为该应用，再设置动作清单。各步出错时仅记录警告，连接照常
export function identify(applications: Tables['applications'], vr: { setManifest(file: string): number }, options: AppOptions): void {
  const { appManifest, appKey, actionManifest, log } = options;
  const added = applications.fn<[string, boolean], number>('AddApplicationManifest')(appManifest, true);
  if (added !== 0) log(`cannot add steamvr app manifest: ${added}`, 'warn');
  const claimed = applications.fn<[number, string], number>('IdentifyApplication')(process.pid, appKey);
  if (claimed !== 0) log(`cannot identify as ${appKey}: ${claimed}`, 'warn');
  const set = vr.setManifest(actionManifest);
  if (set !== 0) log(`action manifest failed: ${set}`, 'warn');
}
