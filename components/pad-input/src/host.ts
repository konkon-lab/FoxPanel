// 主窗口中显示方的状态：主进程部分发布的状态(响应式)，以及打开绑定界面的方法。

import { computed } from 'vue';
import { ownMain } from '../../_shared/window/remote-state.ts';
import { BINDINGS } from './channels.ts';
import { NO_HOST, readHost } from './state.ts';

const main = ownMain(readHost);
export const { connect } = main;

// 主进程部分尚未提供状态时视为未连接
export const host = computed(() => main.local.value ?? NO_HOST);

// 打开 SteamVR 的按键绑定界面：由主进程部分执行
export const openBindings = (): void => main.send(BINDINGS);
