// 面板页面、媒体页面、画布页面的 preload：仅将 PageApi 暴露为 window.fox，组件管理、应用设置、窗口控制等接口对这三种页面不可用。

import { contextBridge, ipcRenderer } from 'electron';
import { PAGE_IPC, type MediaPlan, type PageApi, type PageLook, type PageSize, type PanelPlan } from '../shared/types.ts';
import { visibleState } from './visible.ts';

// 该面板是否正在显示：宿主在状态变化时发送
const visible = visibleState();
ipcRenderer.on(PAGE_IPC.visibleEvent, (_e, on: unknown) => visible.receive(on));

const fox: PageApi = {
  plan: () => ipcRenderer.invoke(PAGE_IPC.plan) as Promise<PanelPlan | MediaPlan>,
  look: () => ipcRenderer.invoke(PAGE_IPC.look) as Promise<PageLook>,
  onLook: fn => { ipcRenderer.on(PAGE_IPC.lookEvent, (_e, look: PageLook) => fn(look)); },
  setDark: on => ipcRenderer.send(PAGE_IPC.setDark, on),
  onVisible: fn => visible.watch(fn),
  onSignal: fn => { ipcRenderer.on(PAGE_IPC.signalEvent, (_e, data: unknown) => fn(data)); },
  hide: () => ipcRenderer.send(PAGE_IPC.hide),
  resize: (width, height) => ipcRenderer.invoke(PAGE_IPC.resize, width, height) as Promise<PageSize>,
  storageCall: (id, call) => ipcRenderer.invoke(PAGE_IPC.storageCall, id, call) as Promise<unknown>,
  busSend: (channel, data) => ipcRenderer.send(PAGE_IPC.busSend, channel, data),
  busListen: (channel, on) => ipcRenderer.send(PAGE_IPC.busListen, channel, on),
  onBus: fn => { ipcRenderer.on(PAGE_IPC.busEvent, (_e, channel: string, data: unknown) => fn(channel, data)); },
  logWrite: (source, text, level) => ipcRenderer.send(PAGE_IPC.logWrite, source, text, level),
  relayUse: (name, on) => ipcRenderer.invoke(PAGE_IPC.relayUse, name, on) as Promise<void>,
  onRelay: fn => { ipcRenderer.on(PAGE_IPC.relayEvent, (_e, name: string, state: unknown, provider: string | null) => fn(name, state, provider)); },
  relayCall: (name, method, args, wait) => ipcRenderer.invoke(PAGE_IPC.relayCall, name, method, args, wait) as Promise<unknown>,
  stateList: () => ipcRenderer.invoke(PAGE_IPC.stateList) as Promise<unknown>,
  onState: fn => { ipcRenderer.on(PAGE_IPC.stateEvent, (_e, id: string, value: unknown) => fn(id, value)); },
};

contextBridge.exposeInMainWorld('fox', fox);
