// 主窗口中显示方的状态：主进程部分推送的状态(响应式)，以及打开绑定界面的方法。

import { shallowRef } from 'vue';
import type { BusService } from '@konkon-lab/foxpanel-sdk';
import { BINDINGS, GET, STATE } from './channels.ts';
import { NO_HOST, readHost, type HostState } from './state.ts';

export const host = shallowRef<HostState>(NO_HOST);

let bus: BusService | null = null;

// 接入总线：接收显示方的状态，并请求当前状态
export function connect(b: BusService): void {
  bus = b;
  b.on(STATE, data => {
    const s = readHost(data);
    if (s) host.value = s;
  });
  b.send(GET);
}

// 打开 SteamVR 的按键绑定界面：由主进程部分执行
export function openBindings(): void {
  bus?.send(BINDINGS);
}
