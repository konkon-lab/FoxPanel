// 主窗口的 preload：把主进程的 IPC 封装成 window.fox(FoxApi)。

import { contextBridge, ipcRenderer } from 'electron';
import type { LogEntry } from '../shared/public/base.ts';
import type { ComponentList, ComponentPreview, ComponentResult, InstallResult } from '../shared/public/components.ts';
import type { CodeComponent, DirListing, FoxApi, InitPayload, SecretReveal, Settings, SysStats, UpdateState, VirtualMicView } from '../shared/public/fox.ts';
import { IPC } from '../shared/types.ts';
import { plainInvoke } from './invoke.ts';

const invoke = plainInvoke((channel, ...args) => ipcRenderer.invoke(channel, ...args));

const fox: FoxApi = {
  init: () => invoke(IPC.init) as Promise<InitPayload>,
  setLanguage: lang => invoke(IPC.language, lang) as Promise<void>,
  onSettings: fn => { ipcRenderer.on(IPC.settingsEvent, (_e, s: Settings) => fn(s)); },
  compList: () => invoke(IPC.compList) as Promise<ComponentList>,
  onCompList: fn => { ipcRenderer.on(IPC.compListEvent, (_e, list: ComponentList) => fn(list)); },
  compPick: () => invoke(IPC.compPick) as Promise<ComponentPreview>,
  compInstall: confirm => invoke(IPC.compInstall, confirm) as Promise<ComponentResult>,
  compRemove: id => invoke(IPC.compRemove, id) as Promise<ComponentResult>,
  compRemoveUnusable: folder => invoke(IPC.compRemoveUnusable, folder) as Promise<ComponentResult>,
  compSet: patch => invoke(IPC.compSet, patch) as Promise<ComponentResult>,
  compSecret: (id, key, value) => invoke(IPC.compSecret, id, key, value) as Promise<ComponentResult>,
  compDevAdd: () => invoke(IPC.compDevAdd) as Promise<InstallResult>,
  compOpenFolder: folder => invoke(IPC.compOpenFolder, folder) as Promise<void>,
  compHostRestart: () => invoke(IPC.compHostRestart) as Promise<void>,
  xrRestart: () => invoke(IPC.xrRestart) as Promise<void>,
  storageCall: (id, call) => invoke(IPC.storageCall, id, call) as Promise<unknown>,
  busSend: (channel, data) => ipcRenderer.send(IPC.busSend, channel, data),
  updateState: () => invoke(IPC.updateState) as Promise<UpdateState>,
  onUpdate: fn => { ipcRenderer.on(IPC.updateEvent, (_e, s: UpdateState) => fn(s)); },
  updateCheck: () => invoke(IPC.updateCheck) as Promise<void>,
  updateDownload: () => invoke(IPC.updateDownload) as Promise<void>,
  updateInstall: () => invoke(IPC.updateInstall) as Promise<void>,
  onBus: fn => { ipcRenderer.on(IPC.busEvent, (_e, channel: string, data: unknown) => fn(channel, data)); },
  stateList: () => invoke(IPC.stateList) as Promise<unknown>,
  onState: fn => { ipcRenderer.on(IPC.stateEvent, (_e, id: string, value: unknown) => fn(id, value)); },
  windowPlan: () => invoke(IPC.windowPlan) as Promise<CodeComponent[]>,
  onWindowPlan: fn => { ipcRenderer.on(IPC.windowPlanEvent, (_e, plan: CodeComponent[]) => fn(plan)); },
  logList: () => invoke(IPC.logList) as Promise<LogEntry[]>,
  onLog: fn => { ipcRenderer.on(IPC.logEvent, (_e, lines: LogEntry[]) => fn(lines)); },
  logWrite: (source, text, level) => ipcRenderer.send(IPC.logWrite, source, text, level),
  dirList: rel => invoke(IPC.dirList, rel) as Promise<DirListing>,
  dirMake: (rel, name) => invoke(IPC.dirMake, rel, name) as Promise<ComponentResult>,
  compSecretReveal: (id, key) => invoke(IPC.compSecretReveal, id, key) as Promise<SecretReveal>,
  compNpm: op => invoke(IPC.compNpm, op) as Promise<InstallResult>,
  marketSearch: refresh => invoke(IPC.marketSearch, refresh) as ReturnType<FoxApi['marketSearch']>,
  marketInfo: (name, version) => invoke(IPC.marketInfo, name, version) as ReturnType<FoxApi['marketInfo']>,
  openExternal: url => invoke(IPC.openExternal, url) as Promise<void>,
  winMinimize: () => ipcRenderer.send(IPC.winMinimize),
  winMaximize: () => ipcRenderer.send(IPC.winMaximize),
  winClose: () => ipcRenderer.send(IPC.winClose),
  onCloseAsk: fn => {
    ipcRenderer.on(IPC.closeAsk, () => fn());
    ipcRenderer.send(IPC.closeHandler);
  },
  closeAnswer: action => ipcRenderer.send(IPC.closeAnswer, action),
  setApp: patch => invoke(IPC.setApp, patch) as Promise<void>,
  graphics: () => invoke(IPC.graphics) as ReturnType<FoxApi['graphics']>,
  virtualMic: () => invoke(IPC.virtualMic) as Promise<VirtualMicView>,
  virtualMicAct: act => invoke(IPC.virtualMicAct, act) as Promise<void>,
  onVirtualMic: fn => { ipcRenderer.on(IPC.virtualMicEvent, (_e, view: VirtualMicView) => fn(view)); },
  openDataDir: (rel?: string) => invoke(IPC.openDataDir, rel ?? '') as Promise<void>,
  onStats: fn => { ipcRenderer.on(IPC.statsEvent, (_e, s: SysStats) => fn(s)); },
};

contextBridge.exposeInMainWorld('fox', fox);
