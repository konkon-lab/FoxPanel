// 核心用到的系统能力：窗口和页面、子进程、加密、对话框、原生接口。由入口(main.ts)接入 electron 和原生接口，测试以假对象替代。

import type { AppBridgeDeps } from './app.ts';
import type { Clock } from './clock.ts';
import type { HostDeps } from './components/host.ts';
import type { ManagerDeps } from './components/manager.ts';
import type { CoordinatorDeps } from './coordinator.ts';
import type { CoreIpcDeps } from './core-ipc.ts';
import type { GraphicsDeps } from './graphics.ts';
import type { IpcMainLike } from './ipc.ts';
import type { PageEvents, PageWindow, PanelPagesDeps, PanelWindowSpec } from './panels.ts';
import type { Attachable, Senders } from './senders.ts';
import type { UpdateSource } from './updater.ts';
import type { MicBackend } from './virtual-mic/backend.ts';
import type { XrThreadDeps } from './xr-thread.ts';
import type { Locale } from '../shared/public/base.ts';
import type { AppSettings } from '../shared/public/fox.ts';
import type { Log } from './logs.ts';

// 主窗口
export interface PlatformWindow extends Omit<CoordinatorDeps['window'], 'send'>, WindowControls {
  send(channel: string, ...args: unknown[]): boolean;   // 发给主窗口；窗口不在时不发，返回 false
  followTheme(): void;   // 按应用设置确定主题，此后随系统配色变化更新底色
  open(): void;          // 打开窗口并加载页面
  show(): void;          // 显示到前面
  stop(): void;          // 退出时的清理
}
type WindowControls = CoreIpcDeps['window'];

// 媒体页面
export type PlatformMedia = CoordinatorDeps['media'] & { stop(): void };

export interface Platform {
  // 路径
  readonly paths: {
    readonly app: string;         // 程序目录：vendor 等随程序带的文件在这里
    readonly dist: string;        // 打包产物的目录
    readonly data: string;        // 数据文件夹
    readonly resources: string;   // 程序资源文件夹：更新源的配置文件在这里
    readonly exe: string;         // 程序的可执行文件
  };
  // 程序信息
  readonly version: string;
  readonly packaged: boolean;     // 是安装包里的程序
  readonly pid: number;
  readonly env: Readonly<Record<string, string | undefined>>;
  systemLocale(): string;         // 系统的界面语言；程序就绪后才能取
  uptime(): number;               // 进程启动后经过的时间(毫秒)
  usage: CoordinatorDeps['usage'];
  // 计时
  readonly clock: Clock;
  monotonic(): number;            // 单调时钟(毫秒)
  // 窗口和页面；opened 在窗口建好、加载地址之前调用
  readonly ipcMain: IpcMainLike;
  createWindow(deps: { app(): AppSettings; locale(): Locale; opened(wc: Attachable): void }): PlatformWindow;
  createMedia(opened: (wc: Attachable) => void): PlatformMedia;
  createPanelWindow(spec: PanelWindowSpec, title: string, events: PageEvents): PageWindow;
  sendTo(page: number, channel: string, ...args: unknown[]): void;           // 发给一个页面(webContents 的 id)；页面已销毁时不发
  limitPermissions(senders: Senders): void;                                  // 会话的限制
  serveFiles(component: (id: string, rel: string) => string | null): void;   // fox:// 的请求；component 将组件 id 和包内路径映射为文件
  // 子进程和工作线程
  readonly hostLibs: HostDeps['shared'];
  forkHost: HostDeps['fork'];
  forkYarn: ManagerDeps['fork'];
  spawnXr: XrThreadDeps['spawn'];
  processCreated: XrThreadDeps['created'];   // 无法查询时抛出异常
  // 系统
  readonly cipher: ManagerDeps['cipher'];
  readonly clipboard: AppBridgeDeps['clipboard'];
  pickPaths: ManagerDeps['pickPaths'];
  openPath: CoreIpcDeps['openPath'];
  openExternal: CoreIpcDeps['openExternal'];
  verifyUser: ManagerDeps['verifyUser'];
  // 原生接口
  readonly handles: Pick<PanelPagesDeps, 'openProcess' | 'duplicate' | 'closeHandle'>;   // 进程之间复制句柄
  readonly graphics: Omit<GraphicsDeps, 'log'> | null;                                   // 显卡的列表和选择；只在 Windows 上有
  micBackend(log: Log): MicBackend;
  updateSource(): UpdateSource;   // 程序就绪后才能取
}
