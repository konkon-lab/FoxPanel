// 应用身份：数据文件夹的 xr/app.vrmanifest(应用键、程序的可执行文件、合成的动作清单)，连上后登记、认领本进程、设动作清单。
// 没登记过应用键时永久登记并设为随 SteamVR 启动；登记过的也再登记一次(更新清单的路径)，不动随 SteamVR 启动的设置。各步出错只记警告。

import fs from 'node:fs';
import path from 'node:path';
import type { Vr } from './backend.ts';

// SteamVR 里显示的名字和说明(和 resources/vr/manifest.vrmanifest 的一样)
export const APP_STRINGS = {
  en_us: { name: 'FoxPanel', description: 'Pluggable VR overlay panel platform; the keyboard and input method come as a preinstalled panel' },
  zh_cn: { name: 'FoxPanel', description: '可拔插的 VR 悬浮面板平台，键盘和输入法是预装的一块面板' },
} as const;

export interface AppSpec {
  appKey: string;
  exe: string;           // 程序的可执行文件(绝对路径)
  args: string;          // 启动参数；空串 = 没有
  actions: string;       // 合成的 actions.json(绝对路径)
}

// 应用清单的内容
export function appManifest(spec: AppSpec): Record<string, unknown> {
  const app: Record<string, unknown> = {
    app_key: spec.appKey,
    launch_type: 'binary',
    binary_path_windows: spec.exe,
    ...(spec.args ? { arguments: spec.args } : {}),
    is_dashboard_overlay: true,
    action_manifest_path: spec.actions,
    strings: APP_STRINGS,
  };
  return { source: 'builtin', applications: [app] };
}

// 写到 dir(数据文件夹的 xr/)，返回路径；内容没变时不写
export function writeAppManifest(dir: string, spec: AppSpec): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'app.vrmanifest');
  const text = `${JSON.stringify(appManifest(spec), null, 2)}\n`;
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  return file;
}

// 连上后：登记应用清单 manifest、把进程 pid 认作应用键、设动作清单 actions
export function register(vr: Vr, manifest: string, spec: AppSpec, pid: number, warn: (text: string) => void): void {
  const step = (what: string, run: () => number): number => {
    try {
      const code = run();
      if (code !== 0) warn(`${what} failed: ${code}`);
      return code;
    } catch (e) {
      warn(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);
      return -1;
    }
  };
  let fresh = false;
  try {
    fresh = !vr.installed(spec.appKey);
  } catch (e) {
    warn(`cannot tell whether ${spec.appKey} is registered: ${e instanceof Error ? e.message : String(e)}`);
  }
  const added = step('app manifest', () => vr.addManifest(manifest));
  if (fresh && added === 0) step('auto launch', () => vr.autoLaunch(spec.appKey));
  step(`identify as ${spec.appKey}`, () => vr.identify(pid, spec.appKey));
  step('action manifest', () => vr.setManifest(spec.actions));
}
