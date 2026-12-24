// 面板页面、媒体页面、画布页面的 preload：仅将 PageApi 暴露为 window.fox，组件管理、应用设置、窗口控制等接口对这三种页面不可用。

import { contextBridge, ipcRenderer } from 'electron';
import { PAGE_IPC, type PageApi, type PageLook, type PageSize } from '../shared/types.ts';
import { plainInvoke } from './invoke.ts';

const invoke = plainInvoke((channel, ...args) => ipcRenderer.invoke(channel, ...args));

const fox: PageApi = {
  plan: () => invoke(PAGE_IPC.plan) as ReturnType<PageApi['plan']>,
  look: () => invoke(PAGE_IPC.look) as Promise<PageLook>,
  onLook: fn => { ipcRenderer.on(PAGE_IPC.lookEvent, (_e, look: PageLook) => fn(look)); },
  setDark: on => ipcRenderer.send(PAGE_IPC.setDark, on),
  onVisible: fn => { ipcRenderer.on(PAGE_IPC.visibleEvent, (_e, on: boolean) => fn(on)); },
  onSignal: fn => { ipcRenderer.on(PAGE_IPC.signalEvent, (_e, data: unknown) => fn(data)); },
  hide: () => ipcRenderer.send(PAGE_IPC.hide),
  resize: (width, height) => invoke(PAGE_IPC.resize, width, height) as Promise<PageSize>,
  storageCall: (id, call) => invoke(PAGE_IPC.storageCall, id, call) as Promise<unknown>,
  busSend: (channel, data) => ipcRenderer.send(PAGE_IPC.busSend, channel, data),
  busListen: (channel, on) => ipcRenderer.send(PAGE_IPC.busListen, channel, on),
  onBus: fn => { ipcRenderer.on(PAGE_IPC.busEvent, (_e, channel: string, data: unknown) => fn(channel, data)); },
  logWrite: (source, text, level) => ipcRenderer.send(PAGE_IPC.logWrite, source, text, level),
  relayUse: (name, on) => invoke(PAGE_IPC.relayUse, name, on) as Promise<void>,
  onRelay: fn => { ipcRenderer.on(PAGE_IPC.relayEvent, (_e, name: string, state: unknown, provider: string | null) => fn(name, state, provider)); },
  relayCall: (name, method, args, wait) => invoke(PAGE_IPC.relayCall, name, method, args, wait) as Promise<unknown>,
  stateList: () => invoke(PAGE_IPC.stateList) as Promise<unknown>,
  onState: fn => { ipcRenderer.on(PAGE_IPC.stateEvent, (_e, id: string, value: unknown) => fn(id, value)); },
};

contextBridge.exposeInMainWorld('fox', fox);
