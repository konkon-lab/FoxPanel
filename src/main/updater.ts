// 检查和安装更新(electron-updater，GitHub Releases)：按设置启动后检查一次、后台下载、接收测试版，下载完成后等待用户点击「重启更新」。
// 开发版(未打包)和没配置更新源的版本不检查。有新版本时状态中包含其发布说明(整理为条目)、发布日期和发布页，主窗口的新版本弹窗用。
// 更新源(electron-updater 的 autoUpdater)是注入项，这里不导入 electron。

import fs from 'node:fs';
import type { AppSettings, UpdateState } from '../shared/public/fox.ts';
import type { Log } from './logs.ts';
import { notesOf, releaseDay, releasePage } from './update-notes.ts';

// 更新源给的一个版本：版本号、发布说明、发布日期(后两项按外部输入收窄)
export interface UpdateRelease {
  version: string;
  releaseNotes?: unknown;
  releaseDate?: unknown;
}

// 更新源里用到的部分
export interface UpdateSource {
  logger: unknown;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  on(event: 'checking-for-update' | 'update-not-available', fn: () => void): unknown;
  on(event: 'update-available' | 'update-downloaded', fn: (info: UpdateRelease) => void): unknown;
  on(event: 'download-progress', fn: (progress: { percent: number }) => void): unknown;
  on(event: 'error', fn: (e: Error) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(): void;
}

export interface UpdaterDeps {
  source: UpdateSource;
  packaged: boolean;            // 是安装包里的程序(从源码启动的不检查)
  feedFile: string;             // 更新源的配置文件(程序资源文件夹里的 app-update.yml)
  emit(s: UpdateState): void;   // 状态变了：发给主窗口
  log: Log;
}

// 新版本的说明：发布说明、发布日期、发布页，随新版本保留在状态中
type About = Pick<UpdateState, 'notes' | 'date' | 'url'>;

// 状态中的这三项：缺失的项省略
function about(notes: UpdateState['notes'], date: string | null | undefined, url: string | null | undefined): About {
  return { ...(notes?.length ? { notes } : {}), ...(date ? { date } : {}), ...(url ? { url } : {}) };
}

// 更新源的配置文件的内容；读不到时是空串
function feedConfig(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export class Updater {
  state: UpdateState = { state: 'idle' };
  private readonly deps: UpdaterDeps;

  constructor(deps: UpdaterDeps) {
    this.deps = deps;
    const autoUpdater = deps.source;
    autoUpdater.logger = null;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = false;   // 已下载的更新仅在用户点击「重启并安装」时安装，程序正常退出时不安装
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }));
    autoUpdater.on('update-not-available', () => this.set({ state: 'latest' }));
    autoUpdater.on('update-available', info => {
      const more = about(notesOf(info.releaseNotes), releaseDay(info.releaseDate), releasePage(feedConfig(deps.feedFile), info.version));
      this.set(autoUpdater.autoDownload ? { state: 'downloading', version: info.version, percent: 0, ...more } : { state: 'available', version: info.version, ...more });
    });
    autoUpdater.on('download-progress', p => this.set({ ...this.state, state: 'downloading', percent: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', info => this.set({ state: 'downloaded', version: info.version, ...about(this.state.notes, this.state.date, this.state.url) }));
    autoUpdater.on('error', e => this.set({ state: 'error', message: String(e) }));
  }

  // 后台下载、是否接收测试版遵循设置
  configure(s: AppSettings): void {
    this.deps.source.autoDownload = s.autoDownload;
    this.deps.source.allowPrerelease = s.prerelease;
  }

  // 更新状态：写一行日志(检查中、下载进度不写)，并发送给主窗口
  private set(s: UpdateState): void {
    const quiet = s.state === 'checking' || (s.state === 'downloading' && (s.percent ?? 0) > 0);
    this.state = s;
    if (!quiet) this.deps.log(`update ${s.state}${s.version ? ` ${s.version}` : ''}${s.message ? `: ${s.message}` : ''}`, s.state === 'error' ? 'warn' : 'info');
    this.deps.emit(s);
  }

  // 检查一次；开发版或未配置更新源时仅更新状态，下载中和已下载时不检查
  async check(): Promise<void> {
    if (!this.deps.packaged) return this.set({ state: 'dev' });
    if (!fs.existsSync(this.deps.feedFile)) return this.set({ state: 'unconfigured' });
    if (this.state.state === 'downloading' || this.state.state === 'downloaded') return;
    await this.attempt(() => this.deps.source.checkForUpdates());
  }

  // 下载已发现的新版本；其他状态下不执行任何操作
  async download(): Promise<void> {
    if (this.state.state !== 'available') return;
    // 首个下载进度到达前即视为下载中
    this.set({ ...this.state, state: 'downloading', percent: 0 });
    await this.attempt(() => this.deps.source.downloadUpdate());
  }

  // 执行更新源的一项操作，失败时状态为 error。electron-updater 抛出之前通常已发 error 事件(状态已是 error)；没发事件的失败在这里给状态
  private async attempt(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch (e) {
      if (this.state.state !== 'error') this.set({ state: 'error', message: String(e) });
    }
  }

  // 已下载：启动安装程序并退出
  install(): void {
    if (this.state.state === 'downloaded') this.deps.source.quitAndInstall();
  }
}
