// 核心自己的 IPC：总线、组件状态、各页面的计划和外观、窗口控制、应用设置、日志、数据文件夹、更新、虚拟麦克风、VR 运行时。
// 组件管理的通道在 ComponentManager.registerIpc，远程服务的在 ServiceRelay.registerIpc；各通道的调用权限见 ipc.ts 的 POLICY。

import type { AppBridge } from './app.ts';
import type { ComponentHosts } from './components/hosts.ts';
import { dataPath, listDirs, makeDir } from './datadir.ts';
import type { Graphics } from './graphics.ts';
import { POLICY, type Ipc } from './ipc.ts';
import type { Log, LogBook } from './logs.ts';
import type { PageBus } from './page-bus.ts';
import type { PanelPages } from './panels.ts';
import type { ServiceRelay } from './relay.ts';
import { readsState, type Senders } from './senders.ts';
import { isLanguage, readApp, type Config } from './settings.ts';
import type { ComponentStates } from './states.ts';
import type { Updater } from './updater.ts';
import type { VirtualMic } from './virtual-mic/virtual-mic.ts';
import type { XrThread } from './xr-thread.ts';
import { isComponentId, isWebUrl } from '../shared/manifest.ts';
import type { ComponentResult } from '../shared/public/components.ts';
import type { DirListing, InitPayload } from '../shared/public/fox.ts';
import { IPC, PAGE_IPC, type CanvasPlan, type MediaPlan, type PageLook, type PageSize, type PanelPagePlan } from '../shared/types.ts';
import { isObject } from '../shared/util.ts';

const LOG_MAX = 2000;   // 页面组件一行日志的最大长度(字符)

export interface CoreIpcDeps {
  config: Pick<Config, 'value' | 'update'>;
  senders: Pick<Senders, 'get'>;
  pageBus: Pick<PageBus, 'accepts' | 'listen'>;
  states: Pick<ComponentStates, 'list'>;
  hosts: Pick<ComponentHosts, 'broadcast'>;
  panels: Pick<PanelPages, 'planOf' | 'resize'>;
  relay: Pick<ServiceRelay, 'tell'>;
  appBridge: Pick<AppBridge, 'refresh'>;
  updater: Pick<Updater, 'state' | 'check' | 'download' | 'install' | 'configure'>;
  graphics: Pick<Graphics, 'read'> | null;   // 只在 Windows 上有
  virtualMic: Pick<VirtualMic, 'view' | 'act'>;
  xr: Pick<XrThread, 'restart'>;
  logs: Pick<LogBook, 'list'>;
  // 主窗口
  window: {
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
    answerClose(action: 'tray' | 'quit'): void;
    closeHandledBy(sender: number): void;   // 关闭方式的询问由页面 sender 显示
    applyLook(): void;                      // 按应用设置更新主题和缩放
    localeChanged(): void;                  // 界面语言已变化：更新托盘菜单
  };
  // 各页面的计划和外观
  pages: {
    busToPages(channel: string, data: unknown, from: number): void;   // 总线消息发给页面 from 以外的页面
    mediaPlan(): MediaPlan;
    look(): PageLook;
    pushLook(): void;   // 外观或界面语言已变化：发给面板页面和媒体页面
  };
  log: Log;
  version: string;   // 程序版本
  dataDir: string;   // 数据文件夹
  openExternal(url: string): Promise<unknown>;   // 用系统的浏览器打开网址
  openPath(dir: string): Promise<unknown>;       // 在资源管理器里打开文件夹
}

export function registerCoreIpc(ipc: Ipc, deps: CoreIpcDeps): void {
  const { config, senders, panels, window, pages, dataDir } = deps;
  // 页面组件发的总线消息：转给组件进程和别的页面(媒体页面、面板页面只能发自己组件的频道)；核心频道和超出大小上限的消息不转发
  ipc.on(IPC.busSend, POLICY.busSend, (e, channel, data) => {
    if (!deps.pageBus.accepts(channel, data)) return;
    deps.hosts.broadcast({ t: 'bus', channel, data });
    pages.busToPages(channel, data, e.sender.id);
  });
  ipc.on(IPC.busListen, POLICY.busListen, (e, channel, on) => deps.pageBus.listen(e.sender.id, channel, on));
  // 主窗口、面板页面加载时取读得到的各组件的状态
  ipc.handle(IPC.stateList, POLICY.stateList, (e): Record<string, unknown> => {
    const info = senders.get(e.sender.id);
    return info ? deps.states.list(id => readsState(info, id)) : {};
  });
  // 面板页面、媒体页面、画布页面取自己的计划
  ipc.handle(PAGE_IPC.plan, POLICY.plan, (e): PanelPagePlan | MediaPlan | CanvasPlan => {
    if (senders.get(e.sender.id)?.kind === 'media') return pages.mediaPlan();
    const plan = panels.planOf(e.sender.id);
    if (!plan) throw new Error('没有这一页的计划');
    return plan;
  });
  ipc.handle(PAGE_IPC.look, POLICY.look, (): PageLook => pages.look());
  // 面板页面换深色 / 浅色：存进设置，全部面板页面一起换
  ipc.on(PAGE_IPC.setDark, POLICY.setDark, (_e, on) => {
    const dark = on === true;
    if (config.value.panels.dark === dark) return;
    config.update({ panels: { dark } });
    pages.pushLook();
  });
  // 面板页面请求显示方隐藏自身：由核心代为调用远程服务 panels 的 open(面板 id, false)
  ipc.on(PAGE_IPC.hide, POLICY.hide, e => {
    const info = senders.get(e.sender.id);
    if (info?.kind === 'panel') deps.relay.tell('panels', 'open', [info.panel, false], { component: info.panel, where: 'panel' });
  });
  // 面板页面改自己的宽高
  ipc.handle(PAGE_IPC.resize, POLICY.resize, (e, width, height): PageSize => {
    const size = panels.resize(e.sender.id, width, height);
    if (!size) throw new Error('该页面不是面板页面');
    return size;
  });
  ipc.handle(IPC.init, POLICY.init, (): InitPayload => ({ settings: config.value, version: deps.version, dataDir }));
  ipc.handle(IPC.language, POLICY.language, (_e, lang) => {
    if (!isLanguage(lang)) return;
    config.update({ language: lang });
    deps.appBridge.refresh();
    pages.pushLook();
    window.localeChanged();
  });
  ipc.on(IPC.winMinimize, POLICY.winMinimize, () => window.minimize());
  ipc.on(IPC.winMaximize, POLICY.winMaximize, () => window.toggleMaximize());
  ipc.on(IPC.winClose, POLICY.winClose, () => window.close());
  ipc.on(IPC.closeAnswer, POLICY.closeAnswer, (_e, action) => {
    if (action === 'tray' || action === 'quit') window.answerClose(action);
  });
  ipc.on(IPC.closeHandler, POLICY.closeHandler, e => window.closeHandledBy(e.sender.id));
  ipc.handle(IPC.setApp, POLICY.setApp, (_e, patch) => {
    const old = config.value.app;
    const next = readApp({ ...old, ...(isObject(patch) ? patch : {}) });
    config.update({ app: next });
    if (next.theme !== old.theme || next.zoom !== old.zoom) window.applyLook();
    deps.updater.configure(next);
  });
  ipc.handle(IPC.graphics, POLICY.graphics, () => deps.graphics?.read() ?? {
    adapters: [], selected: config.value.app.gpu, applied: 'system', preferred: '', error: '',
  });
  // 设置页的虚拟麦克风一节：读取情况；恢复录音音量、安装驱动(传入的内容由 VirtualMic 收窄)
  ipc.handle(IPC.virtualMic, POLICY.virtualMic, () => deps.virtualMic.view());
  ipc.handle(IPC.virtualMicAct, POLICY.virtualMicAct, (_e, act) => {
    deps.virtualMic.act(act);
  });
  ipc.handle(IPC.openExternal, POLICY.openExternal, async (_e, url) => {
    if (isWebUrl(url)) await deps.openExternal(url);
  });
  ipc.on(IPC.logWrite, POLICY.logWrite, (_e, source, text, level) => {
    if (isComponentId(source) && typeof text === 'string') deps.log(text.slice(0, LOG_MAX), level === 'warn' || level === 'error' ? level : 'info', source);
  });
  ipc.handle(IPC.logList, POLICY.logList, () => deps.logs.list);
  // 数据文件夹的目录浏览(目录设置的选择框)和打开文件夹：路径限制在数据文件夹里
  ipc.handle(IPC.dirList, POLICY.dirList, (_e, rel): DirListing => listDirs(dataDir, rel));
  ipc.handle(IPC.dirMake, POLICY.dirMake, (_e, rel, name): ComponentResult => makeDir(dataDir, rel, name));
  ipc.handle(IPC.openDataDir, POLICY.openDataDir, async (_e, rel) => {
    const dir = dataPath(dataDir, rel);
    if (dir !== null) await deps.openPath(dir);
  });
  ipc.handle(IPC.updateState, POLICY.updateState, () => deps.updater.state);
  ipc.handle(IPC.updateCheck, POLICY.updateCheck, () => deps.updater.check());
  ipc.handle(IPC.updateDownload, POLICY.updateDownload, () => deps.updater.download());
  ipc.handle(IPC.updateInstall, POLICY.updateInstall, () => deps.updater.install());
  // 状态栏里点「VR 运行时已停止」那一项
  ipc.handle(IPC.xrRestart, POLICY.xrRestart, () => deps.xr.restart());
}
