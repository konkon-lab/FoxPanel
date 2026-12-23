// 主进程入口：把设置、主窗口、组件管理、组件进程、远程服务、应用信息、面板页面、VR 运行时、更新组装在一起，注册核心自己的 IPC，启动和退出。

import { app, autoUpdater, clipboard, crashReporter, dialog, ipcMain, safeStorage, session, shell, utilityProcess, webContents } from 'electron';
import electronUpdater from 'electron-updater';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AppBridge } from './app.ts';
import { dataPath, listDirs, makeDir } from './datadir.ts';
import { devComponents } from './dev.ts';
import { appUsage, isElevated, relaunchElevated, verifyUser } from './desktop.ts';
import { Graphics } from './graphics.ts';
import { listGraphicsAdapters } from './graphics-native.ts';
import { createIpc, POLICY } from './ipc.ts';
import { LogBook } from './logs.ts';
import { Diagnostics, exceptionSummary } from './diagnostics.ts';
import { PageBus } from './page-bus.ts';
import { MediaPage } from './pages.ts';
import { closeHandle, createPanelWindow, duplicate, openProcess } from './panel-window.ts';
import { PanelPages, planIds, type PanelSpec } from './panels.ts';
import { ServiceRelay } from './relay.ts';
import { adopt, limitPermissions, readsState, Senders } from './senders.ts';
import { ComponentStates } from './states.ts';
import { isLanguage, loadSettings, readApp, saveSettings } from './settings.ts';
import { Updater } from './updater.ts';
import { MainWindow } from './window.ts';
import { APP_KEY, spawnWorker, XrThread } from './xr-thread.ts';
import { ComponentHosts } from './components/hosts.ts';
import type { InstallOutcome, MicBackend } from './virtual-mic/backend.ts';
import { cableBackend, cablePresent, cableSystem, isCableInterface } from './virtual-mic/cable.ts';
import { type CableAction, type CableInstallRun, installCable, SETUP_FILE, spawnHidden, systemRootOf, uninstallCable } from './virtual-mic/cable-install.ts';
import { defaultEndpoints, keepDefaults, setDefaultEndpoint } from './virtual-mic/defaults.ts';
import { EXIT, runDriverSetup, setupAction } from './virtual-mic/driver-setup.ts';
import { noBackend } from './virtual-mic/none.ts';
import { VirtualMic } from './virtual-mic/virtual-mic.ts';
import { ComponentManager } from './components/manager.ts';
import { handleScheme, registerScheme } from './components/protocol.ts';
import { HOST_LIBS, LIB_DIR, PANEL_LIBS } from '../shared/libs.ts';
import { isComponentId, isWebUrl, textOf } from '../shared/manifest.ts';
import {
  IPC, PAGE_IPC, type CanvasPlan, type ComponentResult, type DirListing, type InitPayload, type Locale, type Log, type MediaPlan, type PageLook,
  type PageSize, type PanelPlan, type Settings, type SysStats,
} from '../shared/types.ts';
import { errorText, isObject, matchLocale } from '../shared/util.ts';
import { closeHandle as closePeer, openPeer } from '../shared/xr-memory.ts';

const DIST = import.meta.dirname;                  // 打包产物的目录(dist/)
const APP_DIR = path.join(DIST, '..');             // 程序目录(vendor 等随程序带的文件在这里)
const PRELOAD = path.join(DIST, 'preload.cjs');
const PAGE_PRELOAD = path.join(DIST, 'preload-page.cjs');   // 面板页面和媒体页面的窄 preload(只有 PageApi)
const PRE_DIR = path.join(DIST, 'components');     // 预装组件和预装组件列表所在的目录
const PACKS_DIR = path.join(DIST, 'packs');        // 预装的组合包所在的目录
const HOST_DIR = path.join(DIST, 'host');          // 页面宿主(面板宿主页、媒体页面、主窗口)的目录
// 开发用的显示方(把每块打开的面板显示成普通窗口)：未打包的程序带环境变量 FOXPANEL_PANELS=1 启动时加载，只在这次运行有效
const DEV_DISPLAY = path.join(DIST, 'dev', 'display-desktop');
const MEDIA_PAGE = 'fox://host/media.html';
const WINDOW_PAGE = 'fox://host/window/index.html';
const UPDATE_DELAY_MS = 10_000;   // 启动后多久检查更新
const STATS_MS = 2000;            // 状态栏 CPU、内存、组件上报的项的刷新间隔
const LOG_MAX = 2000;             // 页面组件一行日志的最大长度(字符)

const dataDir = (): string => app.getPath('userData');
const configFile = (): string => path.join(dataDir(), 'config.json');

// 各窗口是哪种页面：IPC 的策略和权限按它判断
const senders = new Senders();

const mainWindow = new MainWindow({
  url: WINDOW_PAGE, preload: PRELOAD, icon: path.join(DIST, 'icons', 'icon.ico'),
  app: () => settings.app,
  locale: () => uiLocale(),
  opened: wc => adoptPage(wc, 'window'),
  // 主窗口关闭即退出(不计媒体页面等隐藏窗口)
  closed: () => void shutdown(),
  sessionEnd: () => closeDiagnostics(),
});
const media = new MediaPage(MEDIA_PAGE, PAGE_PRELOAD, wc => adoptPage(wc, 'media'));

// 运行日志：新行推给主窗口和组件进程；组件进程建好之前的行在它启动时补发
const logs = new LogBook(lines => {
  mainWindow.send(IPC.logEvent, lines);
  host?.logs(lines);
});

// 写一行运行日志；source = 组件 id，空 = 宿主
const log: Log = (text, level = 'info', source = '') => logs.add(source, text, level);

// 页面发来的 IPC 都经它注册：按发送方是哪种页面决定处理不处理
const ipc = createIpc({ ipcMain, senders, log });

// 总线在页面一侧的投递：媒体页面、面板页面仅接收自身登记的频道
const pageBus = new PageBus({
  senders, log,
  send: (page, channel, data) => {
    const wc = webContents.fromId(page);
    if (wc && !wc.isDestroyed()) wc.send(IPC.busEvent, channel, data);
  },
});

// 组件自己的状态：发给主窗口和加载了该组件的面板页面
const states = new ComponentStates({
  log,
  send: (id, value) => {
    for (const page of senders.readers(id)) {
      const wc = webContents.fromId(page);
      if (wc && !wc.isDestroyed()) wc.send(IPC.stateEvent, id, value);
    }
  },
});

// boot() 读出设置、assemble() 创建以下对象之后，才开始有 IPC、窗口和定时器用到它们
let settings: Settings;
let graphics: Graphics | null = null;
let relay: ServiceRelay;
let appBridge: AppBridge;
let panels: PanelPages;
let components: ComponentManager;
let host: ComponentHosts;
let xr: XrThread;
let virtualMic: VirtualMic;
let diagnostics: Diagnostics;
let updater: Updater;

let statsTimer: NodeJS.Timeout | undefined;
let lookSig = '';        // 发给面板页面和媒体页面的最近一份外观(JSON)
let hostLoadTurn = 0;    // loadHost 的调用次数：等待解密期间出现新调用时，旧调用作废
let stopped = false;     // 已进入退出流程
let ended = false;       // 组件进程均已退出，程序可以结束
let again = false;       // 退出流程中用户再次启动了程序：结束后重新启动

const saveConfig = (): void => saveSettings(configFile(), settings);

// 界面语言：跟随系统时按系统语言选择
const uiLocale = (): Locale => (settings.language === 'system' ? matchLocale(app.getLocale()) : settings.language);

// 面板页面和媒体页面的外观和界面语言
const pageLook = (): PageLook => ({ dark: settings.panels.dark, locale: uiLocale() });

// 媒体页面的计划：清单写了 media 入口的组件及其可访问的远程服务
const mediaPlan = (): MediaPlan => components.store.mediaPlan(settings.components);

// 媒体页面的计划里的组件 id
const mediaIds = (plan: MediaPlan): string[] => plan.components.map(c => c.id);

// 主窗口或媒体页面的窗口建好(加载地址之前)：登记它是哪种页面(媒体页面附带其加载的组件 id 和可访问的远程服务)，加上页面限制；
// 页面重新加载或销毁时清除其登记的总线频道，销毁时其远程服务订阅不再计入
function adoptPage(wc: Electron.WebContents, kind: 'window' | 'media'): void {
  const plan = kind === 'media' ? mediaPlan() : null;
  adopt(senders, wc, kind, plan ? mediaIds(plan) : [], plan?.remotes ?? []);
  const id = wc.id;
  wc.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) pageBus.drop(id);
  });
  wc.once('destroyed', () => {
    pageBus.drop(id);
    relay.pagesChanged();
  });
}

// 面板目录和各块面板页面需加载的内容
function panelSpecs(): PanelSpec[] {
  const plans = new Map(components.store.panelPlans(settings.components).map(p => [p.id, p]));
  return components.store.panelInfos(settings.components).flatMap(info => {
    const plan = plans.get(info.id);
    return plan ? [{ info, plan }] : [];
  });
}

// 总线消息发给页面：媒体页面、面板页面里登记了这个频道的，以及主窗口(接收全部)；from = 发出它的页面(webContents 的 id)，不回发给发送方
function busToPages(channel: string, data: unknown, from?: number): void {
  pageBus.deliver(channel, data, from);
  if (mainWindow.webContents?.id !== from) mainWindow.send(IPC.busEvent, channel, data);
}

// 外观(深色、界面语言)与页面当前持有的不一致时发送给全部面板页面、画布页面和媒体页面
function pushLook(): void {
  const look = pageLook();
  const sig = JSON.stringify(look);
  if (sig === lookSig) return;
  lookSig = sig;
  panels.sendAll(PAGE_IPC.lookEvent, look);
  media.webContents?.send(PAGE_IPC.lookEvent, look);
}

// 过 ms 毫秒调 fn；返回取消函数(各部分的计时注入项)
function setTimer(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
}

// 面板页面：只有生效的显示方所在的进程能开；页面登记成面板页面，附带其计划中的组件 id 和远程服务。
// 画布页面：只有开它的组件所在的进程能开；页面登记成这个组件的画布页面，附带其可访问的远程服务
function newPanels(): PanelPages {
  return new PanelPages({
    display: () => components.store.servingId('panels', settings.components),
    canvas: (component, entry) => components.store.canvasPlan(component, entry, settings.components),
    createWindow: (spec, events) => createPanelWindow(spec, PAGE_PRELOAD, textOf(spec.name, uiLocale()), events),
    adopt: (page, plan) => {
      if (plan.kind === 'panel') senders.addPanel(page, plan.id, planIds(plan), plan.remotes);
      else senders.addCanvas(page, plan.id, plan.remotes);
    },
    dropped: page => {
      senders.remove(page);
      pageBus.drop(page);
      relay.pagesChanged();
    },
    restarted: page => pageBus.drop(page),
    openProcess, duplicate, closeHandle,
    setTimer,
    listed: list => host.panels([...list]),
    failed: () => components.hostChanged(),
    toRuntime: m => xr.send(m),
    log,
  });
}

const CABLE_SETUP = path.join(APP_DIR, 'vendor', 'vbcable', SETUP_FILE);   // 程序附带的 VB-CABLE 安装程序
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

// 安装、卸载驱动时启动脚本所需的参数；hwnd 是系统确认窗口的所有者
const cableRun = (hwnd: bigint): CableInstallRun => ({ systemRoot: systemRootOf(process.env['SystemRoot']), exe: CABLE_SETUP, hwnd });

// 安装 VB-CABLE：安装前后的默认播放设备、默认录音设备保持不变
function installDriver(hwnd: bigint): Promise<InstallOutcome> {
  return keepDefaults(
    () => installCable(cableRun(hwnd), { spawn: spawnHidden, present: () => cablePresent(cableSystem.list), wait }),
    { read: defaultEndpoints, set: setDefaultEndpoint, taken: isCableInterface, wait, log },
  );
}

// 虚拟麦克风的后端：Windows 上为 VB-CABLE，安装程序位于程序目录的 vendor/vbcable 中；其他系统上无驱动。
// owner 给出系统确认窗口的所有者(窗口的句柄)，无所有者时为 0
function micBackend(owner: () => bigint): MicBackend {
  if (process.platform !== 'win32') return noBackend();
  return cableBackend({
    included: fs.existsSync(CABLE_SETUP),
    ...cableSystem,
    install: () => installDriver(owner()),
    uninstall: () => uninstallCable(cableRun(owner()), { spawn: spawnHidden }),
  });
}

// 附带安装、卸载驱动的开关启动时：不打开窗口，完成后以结果作为退出码
function driverSetup(action: CableAction): Promise<number> {
  const backend = micBackend(() => 0n);
  return runDriverSetup(action, {
    included: backend.driver?.included === true,
    install: () => backend.install('install'),
    uninstall: () => backend.uninstall(),
  });
}

// 虚拟麦克风：提供给组件的状态变化时发送给各组件进程，提供给主窗口的状态变化时发送给主窗口
function newVirtualMic(): VirtualMic {
  return new VirtualMic({
    backend: micBackend(() => mainWindow.nativeHandle()),
    now: () => performance.now(),
    pid: process.pid,
    log,
    stateChanged: state => host.virtualMicState(state),
    viewChanged: view => mainWindow.send(IPC.virtualMicEvent, view),
  });
}

// VR 运行时的工作线程：第一个组件取用时起；它要的页面的帧由面板页面直接交给它，线程没了时面板页面停止交帧
function newXr(): XrThread {
  const sim = process.env['FOXPANEL_VR_SIM'];
  return new XrThread({
    spawn: () => spawnWorker(path.join(DIST, 'xr-worker.js')),
    start: () => ({
      appKey: APP_KEY, appDir: APP_DIR, dataDir: dataDir(), exe: process.execPath, args: app.isPackaged ? '' : app.getAppPath(),
      dll: path.join(APP_DIR, 'vendor', 'openvr', 'openvr_api.dll'), sim: sim ? sim : null,
    }),
    created: pid => {
      try {
        const peer = openPeer(pid);
        if (!peer) return null;
        closePeer(peer.handle);
        return peer.created.toString();
      } catch (e) {
        log(`vr: cannot open process ${pid}: ${errorText(e)}`, 'warn');
        return null;
      }
    },
    wanted: pages => panels.want(pages),
    release: (id, seq) => panels.runtimeRelease(id, seq),
    lost: () => panels.runtimeGone(),
    changed: () => sendStats(),
    setTimer,
    now: () => Date.now(),
    log,
  });
}

// 远程服务：提供方依据清单的 provides，生效的依据选用记录，状态和生效的提供方发给订阅了的组件进程和页面
function newRelay(): ServiceRelay {
  return new ServiceRelay({
    providers: name => components.store.providers(name, settings.components),
    serving: name => components.store.servingId(name, settings.components),
    isEvery: name => components.store.isEvery(name),
    senders,
    toPage: (id, name, state, provider) => {
      const wc = webContents.fromId(id);
      if (wc && !wc.isDestroyed()) wc.send(IPC.relayEvent, name, state, provider);
    },
    log,
  });
}

// 应用信息：程序版本、界面语言、装着的组件，推给全部组件进程；组件请求的启停组件、剪贴板操作也经由此对象
function newAppBridge(): AppBridge {
  return new AppBridge({
    hosts: () => host,
    version: app.getVersion(),
    runtime: { startupMs: Math.round(process.uptime() * 1000), gpuVendor: graphics?.vendor ?? null },
    packaged: app.isPackaged,
    locale: uiLocale,
    components: () => components.store.appComponents(settings.components),
    setOn: (id, on) => {
      try {
        components.apply({ kind: 'on', id, on });
      } catch (e) {
        log(`cannot switch ${id}: ${errorText(e)}`, 'warn');
      }
    },
    clipboard,
  });
}

// 组件管理：设置存进配置文件并推给主窗口；核心的通知发到组件进程和各页面
function newComponents(): ComponentManager {
  return new ComponentManager({
    userData: dataDir(), preinstalled: PRE_DIR, packs: PACKS_DIR, workspace: !app.isPackaged, log,
    extra: devComponents(process.env, app.isPackaged, DEV_DISPLAY),
    yarn: path.join(app.getAppPath(), 'vendor', 'yarn', 'yarn.cjs'), version: app.getVersion(),
    // yarn.cjs 由 dist/yarn-host.cjs 在 utilityProcess 里运行
    fork: (script, args, o) => utilityProcess.fork(path.join(DIST, 'yarn-host.cjs'), [script, ...args], { cwd: o.cwd, env: o.env, stdio: 'pipe', serviceName: 'FoxPanel yarn' }),
    cipher: {
      encrypt: async text => {
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('系统加密不可用，不能保存');
        return (await safeStorage.encryptStringAsync(text)).toString('base64');
      },
      decrypt: async stored => (await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'))).result,
    },
    get: () => settings.components,
    save: s => {
      settings.components = s;
      saveConfig();
      mainWindow.send(IPC.settingsEvent, settings);
    },
    changed: componentsChanged,
    bus: (channel, data) => {
      host.bus(channel, data);
      busToPages(channel, data);
    },
    host: () => host,
    send: (channel, data) => {
      const w = mainWindow.window;
      if (!w || w.isDestroyed()) return false;
      w.webContents.send(channel, data);
      return true;
    },
    pickPaths: options => {
      const w = mainWindow.window;
      return w ? dialog.showOpenDialog(w, options) : dialog.showOpenDialog(options);
    },
    openPath: folder => shell.openPath(folder),
    verifyUser,
    pageErrors: () => panels.errors,
  });
}

// 组件变了：媒体页面能用的组件 id 和远程服务随新计划更新，面板页面(重载计划有变化的页面)、
// 远程服务的提供方、应用信息、组件进程、媒体页面、VR 运行时的动作声明按新组件更新
function componentsChanged(): void {
  const plan = mediaPlan();
  senders.loadMedia(mediaIds(plan), plan.remotes);
  panels.sync(panelSpecs());
  relay.sync();
  xr.fragments(components.store.xrFragments(settings.components));
  appBridge.refresh();
  void loadHost();
}

// 交给组件进程的模块各在哪：模块名 → 文件地址
function hostLibs(): Record<string, string> {
  const require = createRequire(import.meta.url);
  const at = (name: typeof HOST_LIBS[number]): string => (name === 'cordis' ? path.join(DIST, LIB_DIR, PANEL_LIBS.cordis) : require.resolve(name));
  return Object.fromEntries(HOST_LIBS.map(name => [name, pathToFileURL(at(name)).href]));
}

// 组件进程：主进程组件在此运行；其发出的总线消息转发给各页面，面板页面、远程服务的消息、通用请求和虚拟麦克风调用交由对应的部分处理
function newHost(): ComponentHosts {
  return new ComponentHosts({
    fork: (file, { name, env }) => utilityProcess.fork(file, [], { serviceName: name, stdio: 'pipe', env }),
    setTimer,
    now: () => Date.now(),
    file: path.join(DIST, 'component-host.js'),
    shared: hostLibs(),
    dataDir: dataDir(),
    storage: components.storage,
    log,
    appDir: APP_DIR,
    bus: busToPages,
    state: (id, value) => states.set(id, value),
    changed: () => components.hostChanged(),
    logs: () => logs.list,
    diagnostics,
    gone: h => {
      relay.hostGone(h);
      panels.hostGone(h);
    },
    exited: h => xr.hostExited(h),
    panels: (m, h) => panels.message(m, h),
    panelList: () => panels.list,
    info: () => appBridge.info(),
    relay: (m, h) => relay.message(m, h),
    request: (m, h) => appBridge.message(m, h),
    xr: (m, h) => xr.message(m, h),
    virtualMic,
    virtualMicState: () => virtualMic.state(),
  });
}

// 创建各部分并相互连接：构造函数仅保存依赖，互相的调用在启动之后才发生
function assemble(): void {
  panels = newPanels();
  components = newComponents();
  relay = newRelay();
  appBridge = newAppBridge();
  virtualMic = newVirtualMic();
  host = newHost();
  xr = newXr();
  updater = new Updater({
    source: electronUpdater.autoUpdater, packaged: app.isPackaged, feedFile: path.join(process.resourcesPath, 'app-update.yml'),
    emit: s => mainWindow.send(IPC.updateEvent, s), log,
  });
  // 安装程序已启动、程序即将为安装更新退出：本次退出不被关闭询问或关闭到托盘阻止
  autoUpdater.on('before-quit-for-update', () => mainWindow.allowQuit());
}

// 组件进程和媒体页面按当前的组件加载。解密 secret 需要等待：等待期间再次调用时，仅最后一次生效
async function loadHost(): Promise<void> {
  const turn = ++hostLoadTurn;
  const list = await components.mainComponents();
  if (turn !== hostLoadTurn || stopped) return;
  host.load(list);
  media.sync(mediaPlan());
}

// 状态栏：CPU、内存；组件上报的项按组件顺序；VR 运行时停下了没有
function sendStats(): void {
  const reported = host.items;
  const items = components.store.active(settings.components).flatMap(c => {
    const item = reported.get(c.manifest.id);
    return item ? [{ id: c.manifest.id, item }] : [];
  });
  const stats: SysStats = { ...appUsage(), items, vrStopped: xr.halted };
  mainWindow.send(IPC.statsEvent, stats);
}

// 核心自己的 IPC(组件管理的在 ComponentManager.registerIpc)；各通道的调用权限见 ipc.ts 的 POLICY
function registerIpc(): void {
  // 页面组件发的总线消息：转给组件进程和别的页面(媒体页面、面板页面只能发自己组件的频道)；核心频道和超出大小上限的消息不转发
  ipc.on(IPC.busSend, POLICY.busSend, (e, channel, data) => {
    if (!pageBus.accepts(channel, data)) return;
    host.bus(channel, data);
    busToPages(channel, data, e.sender.id);
  });
  ipc.on(IPC.busListen, POLICY.busListen, (e, channel, on) => pageBus.listen(e.sender.id, channel, on));
  // 主窗口、面板页面加载时取读得到的各组件的状态
  ipc.handle(IPC.stateList, POLICY.stateList, (e): Record<string, unknown> => {
    const info = senders.get(e.sender.id);
    return info ? states.list(id => readsState(info, id)) : {};
  });
  // 面板页面、媒体页面、画布页面取自己的计划
  ipc.handle(PAGE_IPC.plan, POLICY.plan, (e): PanelPlan | MediaPlan | CanvasPlan => {
    if (senders.get(e.sender.id)?.kind === 'media') return mediaPlan();
    const plan = panels.planOf(e.sender.id);
    if (!plan) throw new Error('没有这一页的计划');
    return plan;
  });
  ipc.handle(PAGE_IPC.look, POLICY.look, (): PageLook => pageLook());
  // 面板页面换深色 / 浅色：存进设置，全部面板页面一起换
  ipc.on(PAGE_IPC.setDark, POLICY.setDark, (_e, on) => {
    const dark = on === true;
    if (settings.panels.dark === dark) return;
    settings.panels = { dark };
    saveConfig();
    mainWindow.send(IPC.settingsEvent, settings);
    pushLook();
  });
  // 面板页面请求显示方隐藏自身：由核心代为调用远程服务 panels 的 open(面板 id, false)
  ipc.on(PAGE_IPC.hide, POLICY.hide, e => {
    const info = senders.get(e.sender.id);
    if (info?.kind === 'panel') relay.tell('panels', 'open', [info.panel, false], { component: info.panel, where: 'panel' });
  });
  // 面板页面改自己的宽高
  ipc.handle(PAGE_IPC.resize, POLICY.resize, (e, width, height): PageSize => {
    const size = panels.resize(e.sender.id, width, height);
    if (!size) throw new Error('该页面不是面板页面');
    return size;
  });
  ipc.handle(IPC.init, POLICY.init, (): InitPayload => ({ settings, version: app.getVersion(), dataDir: dataDir() }));
  ipc.handle(IPC.language, POLICY.language, (_e, lang) => {
    if (!isLanguage(lang)) return;
    settings.language = lang;
    saveConfig();
    appBridge.refresh();
    pushLook();
    mainWindow.localeChanged();
  });
  ipc.on(IPC.winMinimize, POLICY.winMinimize, () => mainWindow.minimize());
  ipc.on(IPC.winMaximize, POLICY.winMaximize, () => mainWindow.toggleMaximize());
  ipc.on(IPC.winClose, POLICY.winClose, () => mainWindow.close());
  ipc.on(IPC.closeAnswer, POLICY.closeAnswer, (_e, action) => {
    if (action === 'tray' || action === 'quit') mainWindow.answerClose(action);
  });
  ipc.on(IPC.closeHandler, POLICY.closeHandler, e => mainWindow.closeHandledBy(e.sender.id));
  ipc.handle(IPC.setApp, POLICY.setApp, (_e, patch) => {
    const old = settings.app;
    const next = readApp({ ...old, ...(isObject(patch) ? patch : {}) });
    saveSettings(configFile(), { ...settings, app: next });
    settings.app = next;
    mainWindow.send(IPC.settingsEvent, settings);
    if (settings.app.theme !== old.theme || settings.app.zoom !== old.zoom) mainWindow.applyLook();
    updater.configure(settings.app);
  });
  ipc.handle(IPC.graphics, POLICY.graphics, () => graphics?.read() ?? {
    adapters: [], selected: settings.app.gpu, applied: 'system', preferred: '', error: '',
  });
  // 设置页的虚拟麦克风一节：读取情况；恢复录音音量、安装驱动(传入的内容由 VirtualMic 收窄)
  ipc.handle(IPC.virtualMic, POLICY.virtualMic, () => virtualMic.view());
  ipc.handle(IPC.virtualMicAct, POLICY.virtualMicAct, (_e, act) => {
    virtualMic.act(act);
  });
  ipc.handle(IPC.openExternal, POLICY.openExternal, async (_e, url) => {
    if (isWebUrl(url)) await shell.openExternal(url);
  });
  ipc.on(IPC.logWrite, POLICY.logWrite, (_e, source, text, level) => {
    if (isComponentId(source) && typeof text === 'string') log(text.slice(0, LOG_MAX), level === 'warn' || level === 'error' ? level : 'info', source);
  });
  ipc.handle(IPC.logList, POLICY.logList, () => logs.list);
  // 数据文件夹的目录浏览(目录设置的选择框)和打开文件夹：路径限制在数据文件夹里
  ipc.handle(IPC.dirList, POLICY.dirList, (_e, rel): DirListing => listDirs(dataDir(), rel));
  ipc.handle(IPC.dirMake, POLICY.dirMake, (_e, rel, name): ComponentResult => makeDir(dataDir(), rel, name));
  ipc.handle(IPC.openDataDir, POLICY.openDataDir, async (_e, rel) => {
    const dir = dataPath(dataDir(), rel);
    if (dir !== null) await shell.openPath(dir);
  });
  components.registerIpc(ipc);
  relay.registerIpc(ipc);
  ipc.handle(IPC.updateState, POLICY.updateState, () => updater.state);
  ipc.handle(IPC.updateCheck, POLICY.updateCheck, () => updater.check(true));
  ipc.handle(IPC.updateInstall, POLICY.updateInstall, () => updater.install());
  // 状态栏里点「VR 运行时已停止」那一项
  ipc.handle(IPC.xrRestart, POLICY.xrRestart, () => xr.restart());
}

function openDiagnostics(): Diagnostics {
  return new Diagnostics(path.join(dataDir(), 'diagnostics.json'), app.getVersion(), () => log('cannot save diagnostics', 'warn'));
}

// 记录正常退出并关闭诊断；已关闭时不做
function closeDiagnostics(): void {
  diagnostics.add({ process: 'main', type: 'app_exit', reason: 'clean-exit' });
  diagnostics.close();
}

// 崩溃转储仅保存在本地(userData/Crashpad)；子进程退出和主进程未捕获的异常写入日志
function installCrashLog(): void {
  crashReporter.start({ uploadToServer: false });
  diagnostics = openDiagnostics();
  // 退出流程等待组件进程期间不结束程序(安装更新时由 app.quit() 关闭窗口)；等待完成后 shutdown() 再次退出
  app.on('will-quit', e => {
    if (stopped && !ended) e.preventDefault();
    else closeDiagnostics();
  });
  app.on('web-contents-created', (_e, wc) => {
    wc.on('console-message', d => {
      if (d.level !== 'error' || !d.message.startsWith('Uncaught ') || !senders.get(wc.id)) return;
      const error = d.message.replace(/^Uncaught (?:\(in promise\) )?/, '');
      diagnostics.add({ type: 'error', process: 'renderer', ...exceptionSummary(error, { url: d.sourceId, line: d.lineNumber }) });
    });
  });
  app.on('child-process-gone', (_e, d) => {
    log(`child process gone: ${d.type} ${d.reason} ${d.exitCode}`, 'warn');
    if (d.type === 'GPU') diagnostics.gone('gpu', d.reason, d.exitCode);
  });
  app.on('render-process-gone', (_e, _wc, d) => {
    log(`page process gone: ${d.reason} ${d.exitCode}`, 'error');
    diagnostics.gone('renderer', d.reason, d.exitCode);
  });
  process.on('uncaughtException', e => {
    diagnostics.add({ type: 'error', process: 'main', ...exceptionSummary(e.stack) });
    log(`main process exception: ${e.stack ?? e.message}`, 'error');
  });
}

// 设置了以管理员身份运行而当前实例无管理员权限：放开单实例锁，以管理员身份启动新实例(返回 true，当前实例应退出)；
// 用户拒绝 UAC 时重新获取锁，以普通权限继续
async function relaunchedAsAdmin(): Promise<boolean> {
  if (!settings.app.admin || isElevated()) return false;
  diagnostics.close();
  app.releaseSingleInstanceLock();
  if (await relaunchElevated()) return true;
  app.requestSingleInstanceLock();
  diagnostics = openDiagnostics();
  log('no admin rights granted, running as a normal user', 'warn');
  return false;
}

// 启动时装着的组件数和开着的组件提供的服务记进日志
function logComponents(): void {
  log(`loaded ${components.store.all.length} components`);
  for (const c of components.store.active(settings.components)) {
    for (const name of c.manifest.provides ?? []) log(`service ${name} started`, 'info', c.manifest.id);
  }
}

async function boot(): Promise<void> {
  installCrashLog();
  settings = loadSettings(configFile(), PRE_DIR, log);
  if (process.platform === 'win32') graphics = new Graphics(settings.app.gpu, { list: listGraphicsAdapters, commandLine: app.commandLine, log });
  await app.whenReady();
  if (await relaunchedAsAdmin()) {
    app.exit(0);
    return;
  }
  mainWindow.followTheme();
  limitPermissions(session.defaultSession, senders);
  assemble();
  components.start();
  lookSig = JSON.stringify(pageLook());
  panels.sync(panelSpecs());
  xr.fragments(components.store.xrFragments(settings.components));
  logComponents();
  handleScheme(HOST_DIR, (id, rel) => components.store.resolve(id, rel));
  virtualMic.start();
  void loadHost();
  updater.configure(settings.app);
  registerIpc();
  mainWindow.open();
  statsTimer = setInterval(sendStats, STATS_MS);
  if (settings.app.autoCheck) setTimeout(() => void updater.check(false), UPDATE_DELAY_MS);
}

// 清理并退出：停止定时器、托盘、组件管理、媒体页面、组件进程、VR 运行时、面板页面；组件进程卸载完组件、运行时收尾后程序才退出。
// 组件进程先停：停止中的进程对运行时的取用保留到它放掉或退出，组件卸载时仍可使用运行时(放掉悬浮层、写进游玩空间的偏移)；
// 运行时在它们之后停，它的线程退出后交给它的帧才统一释放，之后销毁页面
async function shutdown(): Promise<void> {
  if (stopped) return;
  stopped = true;
  clearInterval(statsTimer);
  mainWindow.stop();
  components.stop();
  media.stop();
  virtualMic.stop();
  await host.stop();
  await xr.stop();
  panels.stop();
  logs.stop();
  ended = true;
  if (again) app.relaunch();
  app.quit();
}

const setupRequested = setupAction(process.argv);
if (setupRequested) {
  void driverSetup(setupRequested).then(code => app.exit(code), () => app.exit(EXIT.failed));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (stopped) again = true;
    else mainWindow.show();
  });
  registerScheme();
  app.on('window-all-closed', () => void shutdown());
  void boot();
}
