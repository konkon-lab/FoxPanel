// 主窗口中显示方的状态：主进程部分推送的状态(响应式)，以及打开绑定界面的方法。

import { computed } from 'vue';
import { remoteState } from '../../_shared/window/remote-state.ts';
import { BINDINGS, GET, STATE } from './channels.ts';
import { NO_HOST, readHost } from './state.ts';

const remote = remoteState({ state: STATE, get: GET }, readHost);

// 主进程部分尚未提供状态时视为未连接
export const host = computed(() => remote.local.value ?? NO_HOST);
export const { connect } = remote;

// 打开 SteamVR 的按键绑定界面：由主进程部分执行
export function openBindings(): void {
  remote.send(BINDINGS);
}
