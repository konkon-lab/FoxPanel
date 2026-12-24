// 主进程入口：把 electron 和原生接口接成核心用的系统能力表，启动和退出核心；单实例、以管理员身份重启、崩溃记录、只装卸驱动的启动方式。

import { app, autoUpdater, clipboard, crashReporter, dialog, ipcMain, safeStorage, session, shell, utilityProcess, webContents } from 'electron';
import electronUpdater from 'electron-updater';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { systemClock } from './clock.ts';
import { createCore, type Core } from './core.ts';
import { appUsage, isElevated, relaunchElevated, verifyUser } from './desktop.ts';
import { Diagnostics, exceptionSummary } from './diagnostics.ts';
import { listGraphicsAdapters } from './graphics-native.ts';
import { MediaPage } from './pages.ts';
import { createPanelWindow } from './panel-window.ts';
import type { Platform } from './platform.ts';
import { limitPermissions } from './senders.ts';
import { MainWindow } from './window.ts';
import { spawnWorker } from './xr-thread.ts';
import { handleScheme, registerScheme } from './components/protocol.ts';
import { EXIT, runDriverSetup, setupAction } from './virtual-mic/driver-setup.ts';
import { systemMicBackend } from './virtual-mic/system.ts';
import { HOST_LIBS, LIB_DIR, PANEL_LIBS } from '../shared/libs.ts';
import { openPeer } from '../shared/xr-memory.ts';
import { closeHandle, duplicateInto, openProcess, PROCESS_DUP_HANDLE } from '../native/handles.ts';

const DIST = import.meta.dirname;                  // 打包产物的目录(dist/)
const APP_DIR = path.join(DIST, '..');             // 程序目录(vendor 等随程序带的文件在这里)
const PRELOAD = path.join(DIST, 'preload.cjs');
const PAGE_PRELOAD = path.join(DIST, 'preload-page.cjs');   // 面板页面、画布页面和媒体页面的窄 preload(只有 PageApi)
const HOST_DIR = path.join(DIST, 'host');          // 页面宿主(面板宿主页、画布宿主页、媒体页面、主窗口)的目录
const MEDIA_PAGE = 'fox://host/media.html';
const WINDOW_PAGE = 'fox://host/window/index.html';

const dataDir = (): string => app.getPath('userData');

let core: Core | null = null;
let mainWindow: MainWindow | null = null;
let diagnostics: Diagnostics | null = null;
let stopped = false;     // 已进入退出流程
let ended = false;       // 组件进程均已退出，程序可以结束
let again = false;       // 退出流程中用户再次启动了程序：结束后重新启动

// 交给组件进程的模块各在哪：模块名 → 文件地址
function hostLibs(): Record<string, string> {
  const require = createRequire(import.meta.url);
  const at = (name: typeof HOST_LIBS[number]): string => (name === 'cordis' ? path.join(DIST, LIB_DIR, PANEL_LIBS.cordis) : require.resolve(name));
  return Object.fromEntries(HOST_LIBS.map(name => [name, pathToFileURL(at(name)).href]));
}

function createPlatform(): Platform {
  return {
    paths: { app: APP_DIR, dist: DIST, data: dataDir(), resources: process.resourcesPath, exe: process.execPath },
    version: app.getVersion(),
    packaged: app.isPackaged,
    pid: process.pid,
    env: process.env,
    systemLocale: () => app.getLocale(),
    uptime: () => process.uptime() * 1000,
    usage: appUsage,
    clock: systemClock,
    monotonic: () => performance.now(),
    ipcMain,
    createWindow: deps => {
      const w = new MainWindow({
        ...deps, url: WINDOW_PAGE, preload: PRELOAD, icon: path.join(DIST, 'icons', 'icon.ico'),
        // 主窗口关闭即退出(不计媒体页面等隐藏窗口)
        closed: () => void shutdown(),
        sessionEnd: closeDiagnostics,
      });
      // 安装程序已启动、程序即将为安装更新退出：本次退出不被关闭询问或关闭到托盘阻止
      autoUpdater.on('before-quit-for-update', () => w.allowQuit());
      mainWindow = w;
      return w;
    },
    createMedia: opened => new MediaPage(MEDIA_PAGE, PAGE_PRELOAD, opened),
    createPanelWindow: (spec, title, events) => createPanelWindow(spec, PAGE_PRELOAD, title, events),
    sendTo: (page, channel, ...args) => {
      const wc = webContents.fromId(page);
      if (wc && !wc.isDestroyed()) wc.send(channel, ...args);
    },
    limitPermissions: senders => limitPermissions(session.defaultSession, senders),
    serveFiles: component => handleScheme(HOST_DIR, component),
    hostLibs: hostLibs(),
    forkHost: (file, { name, env }) => utilityProcess.fork(file, [], { serviceName: name, stdio: 'pipe', env }),
    // yarn.cjs 由 dist/yarn-host.cjs 在 utilityProcess 里运行
    forkYarn: (script, args, { cwd, env }) => utilityProcess.fork(path.join(DIST, 'yarn-host.cjs'), [script, ...args], { cwd, env, stdio: 'pipe', serviceName: 'FoxPanel yarn' }),
    spawnXr: () => spawnWorker(path.join(DIST, 'xr-worker.js')),
    processCreated: pid => {
      const peer = openPeer(pid);
      if (!peer) return null;
      closeHandle(peer.handle);
      return peer.created.toString();
    },
    cipher: {
      encrypt: async text => {
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('系统加密不可用，不能保存');
        return (await safeStorage.encryptStringAsync(text)).toString('base64');
      },
      decrypt: async stored => (await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'))).result,
    },
    clipboard,
    pickPaths: options => {
      const w = mainWindow?.window;
      return w ? dialog.showOpenDialog(w, options) : dialog.showOpenDialog(options);
    },
    openPath: folder => shell.openPath(folder),
    openExternal: url => shell.openExternal(url),
    verifyUser,
    handles: { openProcess: pid => openProcess(pid, PROCESS_DUP_HANDLE), duplicate: duplicateInto, closeHandle },
    graphics: { list: listGraphicsAdapters, commandLine: app.commandLine },
    micBackend: log => systemMicBackend({ appDir: APP_DIR, owner: () => mainWindow?.nativeHandle() ?? 0n, setTimer: systemClock.setTimer, log }),
    updateSource: () => electronUpdater.autoUpdater,
  };
}

// 打开诊断记录：交给核心，崩溃和退出也写入它
function openDiagnostics({ log }: Core): Diagnostics {
  return diagnostics = new Diagnostics(path.join(dataDir(), 'diagnostics.json'), app.getVersion(), log, systemClock.now);
}

// 记录正常退出并关闭诊断；已关闭时不做
function closeDiagnostics(): void {
  diagnostics?.add({ process: 'main', type: 'app_exit', reason: 'clean-exit' });
  diagnostics?.close();
}

// 子进程退出和主进程未捕获的异常写入日志和诊断记录
function installCrashLog({ log, knows }: Core): void {
  // 退出流程等待组件进程期间不结束程序(安装更新时由 app.quit() 关闭窗口)；等待完成后 shutdown() 再次退出
  app.on('will-quit', e => {
    if (stopped && !ended) e.preventDefault();
    else closeDiagnostics();
  });
  app.on('web-contents-created', (_e, wc) => {
    wc.on('console-message', d => {
      if (d.level !== 'error' || !d.message.startsWith('Uncaught ') || !knows(wc.id)) return;
      const error = d.message.replace(/^Uncaught (?:\(in promise\) )?/, '');
      diagnostics?.add({ type: 'error', process: 'renderer', ...exceptionSummary(error, { url: d.sourceId, line: d.lineNumber }) });
    });
  });
  app.on('child-process-gone', (_e, d) => {
    log(`child process gone: ${d.type} ${d.reason} ${d.exitCode}`, 'warn');
    if (d.type === 'GPU') diagnostics?.gone('gpu', d.reason, d.exitCode);
  });
  app.on('render-process-gone', (_e, _wc, d) => {
    log(`page process gone: ${d.reason} ${d.exitCode}`, 'error');
    diagnostics?.gone('renderer', d.reason, d.exitCode);
  });
  process.on('uncaughtException', e => {
    diagnostics?.add({ type: 'error', process: 'main', ...exceptionSummary(e.stack) });
    log(`main process exception: ${e.stack ?? e.message}`, 'error');
  });
}

// 放开单实例锁，以管理员身份启动新实例(返回 true，当前实例应退出)；用户拒绝 UAC 时重新获取锁
async function relaunchedAsAdmin(): Promise<boolean> {
  app.releaseSingleInstanceLock();
  if (await relaunchElevated()) return true;
  app.requestSingleInstanceLock();
  return false;
}

async function boot(): Promise<void> {
  crashReporter.start({ uploadToServer: false });   // 崩溃转储仅保存在本地(userData/Crashpad)
  const started = core = createCore(createPlatform());
  let opened = openDiagnostics(started);
  installCrashLog(started);
  await app.whenReady();
  // 设置了以管理员身份运行而当前实例无管理员权限：启动新实例期间诊断记录由新实例使用，当前实例先关闭；用户拒绝时以普通权限继续
  if (started.config.value.app.admin && !isElevated()) {
    opened.close();
    if (await relaunchedAsAdmin()) {
      app.exit(0);
      return;
    }
    opened = openDiagnostics(started);
    started.log('no admin rights granted, running as a normal user', 'warn');
  }
  started.start(opened);
}

// 核心停止之后程序才退出
async function shutdown(): Promise<void> {
  if (stopped) return;
  stopped = true;
  await core?.stop();
  ended = true;
  if (again) app.relaunch();
  app.quit();
}

// 附带安装、卸载驱动的开关启动时：不打开窗口，系统确认窗口无所有者，完成后以结果作为退出码
const setupRequested = setupAction(process.argv);
if (setupRequested) {
  const backend = systemMicBackend({ appDir: APP_DIR, owner: () => 0n, setTimer: systemClock.setTimer, log: text => console.log(text) });
  void runDriverSetup(setupRequested, backend).then(code => app.exit(code), () => app.exit(EXIT.failed));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (stopped) again = true;
    else core?.show();
  });
  registerScheme();
  app.on('window-all-closed', () => void shutdown());
  void boot();
}
