// 核心的装配：按系统能力表(platform.ts)创建设置、组件管理、组件进程、远程服务、应用信息、面板页面、VR 运行时、虚拟麦克风、更新各部分，
// 相互连接，依次启动和停止。不导入 electron。

import path from 'node:path';
import { AppBridge } from './app.ts';
import { ComponentHosts } from './components/hosts.ts';
import { ComponentManager } from './components/manager.ts';
import * as plans from './components/plans.ts';
import { Coordinator } from './coordinator.ts';
import { registerCoreIpc } from './core-ipc.ts';
import { devComponents } from './dev.ts';
import type { Diagnostics } from './diagnostics.ts';
import { Graphics } from './graphics.ts';
import { createIpc } from './ipc.ts';
import { LogBook, type Log } from './logs.ts';
import { PageBus } from './page-bus.ts';
import { PanelPages } from './panels.ts';
import type { Platform, PlatformMedia, PlatformWindow } from './platform.ts';
import { ServiceRelay } from './relay.ts';
import { Senders } from './senders.ts';
import { Config } from './settings.ts';
import { ComponentStates } from './states.ts';
import { StatusItems } from './status.ts';
import { Updater } from './updater.ts';
import { micHostPart } from './virtual-mic/port.ts';
import { VirtualMic } from './virtual-mic/virtual-mic.ts';
import { APP_KEY, XrThread } from './xr-thread.ts';
import { textOf } from '../shared/manifest.ts';
import { IPC } from '../shared/types.ts';
import { errorText } from '../shared/util.ts';

export const UPDATE_DELAY_MS = 10_000;   // 启动后多久检查更新
export const STATS_MS = 2000;            // 状态栏 CPU、内存、组件上报的项的刷新间隔

export interface Core {
  readonly log: Log;
  readonly config: Pick<Config, 'value'>;
  knows(page: number): boolean;            // 是登记了的页面(webContents 的 id)
  start(diagnostics: Diagnostics): void;   // 程序就绪之后调用一次
  show(): void;                            // 主窗口显示到前面；尚未启动时不做
  stop(): Promise<void>;                   // 各部分停止、组件进程均已退出后完成
}

// 启动前已有的部分
interface Base {
  senders: Senders;            // 各窗口是哪种页面：IPC 的策略和权限按它判断
  logs: LogBook;
  log: Log;
  config: Config;
  graphics: Graphics;
  stopped(): boolean;          // 已开始停止
}

// 启动和停止时用到的部分
interface Parts {
  window: PlatformWindow;
  media: PlatformMedia;
  components: ComponentManager;
  panels: PanelPages;
  hosts: ComponentHosts;
  xr: XrThread;
  virtualMic: VirtualMic;
  updater: Updater;
  coordinator: Coordinator;
  registerIpc(): void;         // 注册页面能调用的通道
}

// 创建各部分并相互连接：构造时仅保存依赖，互相的调用在启动之后才发生
function connect(platform: Platform, base: Base, diagnostics: Diagnostics): Parts {
  const { paths, clock, packaged, version } = platform;
  const { senders, logs, log, config, graphics } = base;

  // 主窗口和媒体页面
  const window = platform.createWindow({
    app: () => config.value.app,
    locale: () => coordinator.locale(),
    opened: wc => coordinator.opened(wc, 'window'),
  });
  const media = platform.createMedia(wc => coordinator.opened(wc, 'media'));

  // 总线在页面一侧的投递：媒体页面、面板页面仅接收自身登记的频道
  const pageBus = new PageBus({ senders, log, now: clock.now, send: (page, channel, data) => platform.sendTo(page, IPC.busEvent, channel, data) });

  // 组件自己的状态：发给主窗口和加载了该组件的面板页面
  const states = new ComponentStates({
    log,
    now: clock.now,
    send: (id, value) => {
      for (const page of senders.readers(id)) platform.sendTo(page, IPC.stateEvent, id, value);
    },
  });

  // 组件上报的状态栏项
  const status = new StatusItems();

  // 面板页面只有生效的显示方所在的进程能开，画布页面只有开它的组件所在的进程能开；页面的登记和收尾由协调部分处理
  const panels: PanelPages = new PanelPages({
    display: () => components.active.servingId('panels'),
    canvas: (component, entry) => plans.canvasPlan(components.active, component, entry),
    createWindow: (spec, events) => platform.createPanelWindow(spec, textOf(spec.name, coordinator.locale()), events),
    adopt: (page, plan) => coordinator.adopt(page, plan),
    dropped: page => coordinator.dropped(page),
    restarted: page => coordinator.restarted(page),
    ...platform.handles,
    setTimer: clock.setTimer,
    now: clock.now,
    listed: list => hosts.broadcast({ t: 'pnList', panels: [...list] }),
    failed: () => components.hostChanged(),
    toRuntime: m => xr.send(m),
    log,
  });

  // 组件管理：设置存进配置文件并推给主窗口；核心的通知发到组件进程和各页面
  const components: ComponentManager = new ComponentManager({
    userData: paths.data, preinstalled: path.join(paths.dist, 'components'), packs: path.join(paths.dist, 'packs'), workspace: !packaged, log,
    // 开发用的显示方：把每块打开的面板显示成普通窗口
    extra: devComponents(platform.env, packaged, path.join(paths.dist, 'dev', 'display-desktop')),
    yarn: path.join(paths.app, 'vendor', 'yarn', 'yarn.cjs'), version,
    fork: platform.forkYarn,
    cipher: platform.cipher,
    get: () => config.value.components,
    save: s => config.update({ components: s }),
    changed: () => coordinator.componentsChanged(),
    bus: (channel, data) => {
      hosts.broadcast({ t: 'bus', channel, data });
      coordinator.busToPages(channel, data);
    },
    host: () => hosts,
    send: (channel, data) => window.send(channel, data),
    pickPaths: platform.pickPaths,
    openPath: platform.openPath,
    verifyUser: platform.verifyUser,
    clock,
    pageErrors: () => panels.errors,
  });

  // 远程服务：提供方依据清单的 provides，生效的依据选用记录，状态和生效的提供方发给订阅了的组件进程和页面
  const relay = new ServiceRelay({
    providers: name => components.active.providers(name),
    serving: name => components.active.servingId(name),
    isEvery: name => components.active.isEvery(name),
    senders,
    toPage: (page, name, state, provider) => platform.sendTo(page, IPC.relayEvent, name, state, provider),
    setTimer: clock.setTimer,
    now: clock.now,
    log,
  });

  // 应用信息：程序版本、界面语言、装着的组件，推给全部组件进程；组件请求的启停组件、剪贴板操作也经由此对象
  const appBridge: AppBridge = new AppBridge({
    hosts: () => hosts,
    version, packaged,
    runtime: { startupMs: Math.round(platform.uptime()), gpuVendor: graphics.vendor ?? null },
    locale: () => coordinator.locale(),
    components: () => plans.appComponents(components.active),
    setOn: (id, on) => {
      try {
        components.apply({ kind: 'on', id, on });
      } catch (e) {
        log(`cannot switch ${id}: ${errorText(e)}`, 'warn');
      }
    },
    clipboard: platform.clipboard,
    log,
  });

  // 虚拟麦克风：提供给组件的状态变化时发送给各组件进程，提供给主窗口的状态变化时发送给主窗口
  const virtualMic = new VirtualMic({
    backend: platform.micBackend(log),
    now: platform.monotonic,
    setTimer: clock.setTimer,
    pid: platform.pid,
    log,
    stateChanged: state => hosts.broadcast({ t: 'vmState', state }),
    viewChanged: view => window.send(IPC.virtualMicEvent, view),
  });

  // VR 运行时的工作线程：第一个组件取用时起；它要的页面的帧由面板页面直接交给它，线程没了时面板页面停止交帧
  const xr = new XrThread({
    spawn: platform.spawnXr,
    start: () => ({
      appKey: APP_KEY, appDir: paths.app, dataDir: paths.data, exe: paths.exe, args: packaged ? '' : paths.app,
      dll: path.join(paths.app, 'vendor', 'openvr', 'openvr_api.dll'), sim: platform.env['FOXPANEL_VR_SIM'] || null,
    }),
    created: pid => {
      try {
        return platform.processCreated(pid);
      } catch (e) {
        log(`vr: cannot open process ${pid}: ${errorText(e)}`, 'warn');
        return null;
      }
    },
    wanted: pages => panels.want(pages),
    release: (id, seq) => panels.runtimeRelease(id, seq),
    lost: () => panels.runtimeGone(),
    changed: () => coordinator.sendStats(),
    setTimer: clock.setTimer,
    now: clock.now,
    log,
  });

  // 组件进程：主进程组件在此运行；其发出的总线消息转发给各页面，各项能力的消息交由 parts 里对应的部分处理
  const hosts: ComponentHosts = new ComponentHosts({
    fork: platform.forkHost,
    setTimer: clock.setTimer,
    now: clock.now,
    file: path.join(paths.dist, 'component-host.js'),
    shared: platform.hostLibs,
    dataDir: paths.data,
    storage: components.storage,
    log,
    appDir: paths.app,
    bus: (channel, data) => coordinator.busToPages(channel, data),
    changed: () => components.hostChanged(),
    diagnostics,
    info: () => appBridge.info(),
    // 进程启动时各项状态当时的一份；此后的变化经 broadcast 发给全部进程
    opening: () => [
      { t: 'info', info: appBridge.info() }, { t: 'pnList', panels: panels.list }, { t: 'vmState', state: virtualMic.state() }, { t: 'logs', lines: logs.list },
    ],
    // 按这里的次序通知：进程停止时先撤销其远程服务，再处理其面板页面
    parts: { app: appBridge, relay, pages: panels, xr, diagnostics, state: states, status, virtualMic: micHostPart(virtualMic) },
  });

  const updater = new Updater({
    source: platform.updateSource(), packaged, feedFile: path.join(paths.resources, 'app-update.yml'),
    emit: s => window.send(IPC.updateEvent, s), log,
  });

  const coordinator: Coordinator = new Coordinator({
    config, components, senders, pageBus, relay, panels, hosts, xr, appBridge, status, window, media,
    usage: platform.usage,
    systemLocale: platform.systemLocale,
    stopped: base.stopped,
  });

  // 页面能调用的通道：核心自己的、组件管理的、远程服务的；按发送方是哪种页面决定处理不处理
  const registerIpc = (): void => {
    const ipc = createIpc({ ipcMain: platform.ipcMain, senders, log, now: clock.now });
    registerCoreIpc(ipc, {
      config, senders, pageBus, states, hosts, panels, relay, appBridge, updater, graphics, virtualMic, xr, logs, log, window, version,
      pages: coordinator,
      dataDir: paths.data,
      openExternal: platform.openExternal,
      openPath: platform.openPath,
    });
    components.registerIpc(ipc);
    relay.registerIpc(ipc);
  };

  return { window, media, components, panels, hosts, xr, virtualMic, updater, coordinator, registerIpc };
}

// 启动时装着的组件数和开着的组件提供的服务记进日志
function logComponents(components: ComponentManager, log: Log): void {
  log(`loaded ${components.store.all.length} components`);
  for (const c of components.active.list) {
    for (const name of c.manifest.provides ?? []) log(`service ${name} started`, 'info', c.manifest.id);
  }
}

// 创建时读取设置并选定显卡，须在程序就绪、GPU 进程启动之前；其余部分在 start() 时创建
export function createCore(platform: Platform): Core {
  const { paths, clock } = platform;
  const senders = new Senders();
  let parts: Parts | null = null;      // start() 创建的各部分
  let stopped = false;
  let cancelStats = (): void => undefined;
  let cancelCheck = (): void => undefined;

  // 运行日志：新行推给主窗口和组件进程；组件进程建好之前的行在它启动时补发
  const logs = new LogBook(lines => {
    parts?.window.send(IPC.logEvent, lines);
    parts?.hosts.broadcast({ t: 'logs', lines });
  }, clock);
  // 写一行运行日志；source = 组件 id，空 = 宿主
  const log: Log = (text, level = 'info', source = '') => logs.add(source, text, level);

  const config = new Config({
    file: path.join(paths.data, 'config.json'), preinstalled: path.join(paths.dist, 'components'), log,
    changed: settings => { parts?.window.send(IPC.settingsEvent, settings); },
  });
  const graphics = new Graphics(config.value.app.gpu, { ...platform.graphics, log });

  // 每隔 STATS_MS 把状态栏的数据发给主窗口
  const everyStats = (coordinator: Coordinator): void => {
    cancelStats = clock.setTimer(() => {
      everyStats(coordinator);
      coordinator.sendStats();
    }, STATS_MS);
  };

  return {
    log, config,
    knows: page => senders.get(page) !== undefined,
    start: diagnostics => {
      const { window, components, panels, xr, virtualMic, updater, coordinator, registerIpc } =
        parts = connect(platform, { senders, logs, log, config, graphics, stopped: () => stopped }, diagnostics);
      window.followTheme();
      // 会话的限制在打开任何窗口之前加上
      platform.limitPermissions(senders);
      components.start();
      panels.sync(coordinator.panelSpecs());
      xr.fragments(plans.xrFragments(components.active));
      logComponents(components, log);
      platform.serveFiles((id, rel) => components.store.resolve(id, rel));
      virtualMic.start();
      void coordinator.loadHost();
      updater.configure(config.value.app);
      registerIpc();
      window.open();
      // 页面的文件和通道就绪之后打开
      coordinator.loadMedia();
      everyStats(coordinator);
      if (config.value.app.autoCheck) cancelCheck = clock.setTimer(() => void updater.check(), UPDATE_DELAY_MS);
    },
    show: () => parts?.window.show(),
    // 组件进程先停：停止中的进程对运行时的取用保留到它放掉或退出，组件卸载时仍可使用运行时(放掉悬浮层、写进游玩空间的偏移)；
    // 运行时在它们之后停，它的线程退出后交给它的帧才统一释放，之后销毁页面
    stop: async () => {
      stopped = true;
      cancelStats();
      cancelCheck();
      if (parts) {
        const { window, media, components, panels, hosts, xr, virtualMic } = parts;
        window.stop();
        components.stop();
        media.stop();
        virtualMic.stop();
        await hosts.stop();
        await xr.stop();
        panels.stop();
      }
      logs.stop();
    },
  };
}
