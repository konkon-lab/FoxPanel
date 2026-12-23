// 配置文件 config.json：读取并收窄为 Settings(缺失项使用默认值，格式无效的项予以修正)、整份保存；
// 当前的设置由 Config 持有。

import fs from 'node:fs';
import { readComponents } from './components/settings.ts';
import type { LanguageSetting } from '../shared/public/base.ts';
import { CLOSE_ACTIONS, THEME_MODES, type AppSettings, type PanelSettings, type Settings } from '../shared/public/fox.ts';
import { DEFAULT_APP } from '../shared/types.ts';
import type { Log } from './logs.ts';
import { errorText, isLocale, isObject } from '../shared/util.ts';

// 主窗口缩放的范围(倍数)
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 1.5;

// AppSettings 里值是开关的键
type AppFlag = { [K in keyof AppSettings]: AppSettings[K] extends boolean ? K : never }[keyof AppSettings];

export const isLanguage = (v: unknown): v is LanguageSetting => v === 'system' || isLocale(v);

// v 在名单里就用它，否则用 fallback
const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => list.find(x => x === v) ?? fallback;

// 显卡选择：只接受预设模式或设备标识，不接受命令行参数和临时 LUID
export function readGpu(v: unknown): string {
  return typeof v === 'string' && (v === 'system' || v === 'high-performance' || /^gpu:[a-f0-9]{64}$/.test(v)) ? v : DEFAULT_APP.gpu;
}

// 应用设置：缩放限制在范围内
export function readApp(v: unknown): AppSettings {
  const o = isObject(v) ? v : {};
  const flag = (k: AppFlag): boolean => {
    const x = o[k];
    return typeof x === 'boolean' ? x : DEFAULT_APP[k];
  };
  const zoom = o['zoom'];
  return {
    closeAction: oneOf(CLOSE_ACTIONS, o['closeAction'], DEFAULT_APP.closeAction),
    admin: flag('admin'),
    theme: oneOf(THEME_MODES, o['theme'], DEFAULT_APP.theme),
    gpu: readGpu(o['gpu']),
    zoom: typeof zoom === 'number' && Number.isFinite(zoom) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom)) : DEFAULT_APP.zoom,
    autoCheck: flag('autoCheck'), autoDownload: flag('autoDownload'), prerelease: flag('prerelease'),
  };
}

// 面板的外观：没写或不是开关时是浅色
export function readPanels(v: unknown): PanelSettings {
  return { dark: isObject(v) && v['dark'] === true };
}

// 配置文件里 settings 的内容 → Settings；preinstalledDir 是预装列表所在的目录(没有分组时用它的)
export function readSettings(raw: unknown, preinstalledDir: string): Settings {
  const o = isObject(raw) ? raw : {};
  return {
    language: isLanguage(o['language']) ? o['language'] : 'system',
    components: readComponents(o['components'], preinstalledDir),
    app: readApp(o['app']),
    panels: readPanels(o['panels']),
  };
}

// 读配置文件。没有文件 = 首次启动，用默认设置；读不了、不是 JSON、内容不是对象时
// 把文件另存一份 <file>.bad 并写日志，用默认设置
export function loadSettings(file: string, preinstalledDir: string, log: Log): Settings {
  let config: unknown;
  let problem = '';
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isObject(config)) problem = 'not an object';
  } catch (e) {
    if (!isObject(e) || e['code'] !== 'ENOENT') problem = errorText(e);
  }
  if (problem) {
    log(`config file unreadable (${problem}), using defaults; a copy is kept as ${file}.bad`, 'warn');
    try {
      fs.copyFileSync(file, `${file}.bad`);
    } catch {
      // 文件本身无法读取时无法保留副本
    }
  }
  return readSettings(isObject(config) ? config['settings'] : undefined, preinstalledDir);
}

// 整份保存：经临时文件替换原文件，写到一半退出时原文件不受影响；
// 替换不了时(Windows 上原文件正被别的程序开着)直接写原文件，不留临时文件
export function saveSettings(file: string, settings: Settings): void {
  const tmp = `${file}.tmp`;
  const data = JSON.stringify({ settings }, null, 2);
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.writeFileSync(file, data);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

export interface ConfigDeps {
  file: string;                          // 配置文件
  preinstalled: string;                  // 预装列表所在的目录
  changed(settings: Settings): void;     // 设置已保存并生效：通知主窗口
  log: Log;
}

// 当前的设置：构造时读配置文件，此后的改动均经 update
export class Config {
  private readonly deps: ConfigDeps;
  private current: Settings;

  constructor(deps: ConfigDeps) {
    this.deps = deps;
    this.current = loadSettings(deps.file, deps.preinstalled, deps.log);
  }

  get value(): Readonly<Settings> {
    return this.current;
  }

  // 改动 patch 里写的几项：整份保存，成功后生效并通知；保存失败时抛出异常，当前的设置不变
  update(patch: Partial<Settings>): void {
    const next = { ...this.current, ...patch };
    saveSettings(this.deps.file, next);
    this.current = next;
    this.deps.changed(next);
  }
}
