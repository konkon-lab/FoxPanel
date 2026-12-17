// 主窗口中显示方的状态：主进程部分发布的状态(响应式)，以及打开绑定界面的方法。

import { computed } from 'vue';
import type { BusService, WindowContext } from '@konkon-lab/foxpanel-sdk';
import { keptState } from '../../_shared/window/remote-state.ts';
import { BINDINGS } from './channels.ts';
import { NO_HOST, readHost } from './state.ts';

const kept = keptState(readHost);
let bus: BusService | null = null;

// 主进程部分尚未提供状态时视为未连接
export const host = computed(() => kept.local.value ?? NO_HOST);

// 接上本组件的状态和总线(主窗口部分加载时)
export function connect(ctx: Pick<WindowContext, 'state' | 'bus'>): void {
  kept.connect(ctx.state);
  bus = ctx.bus;
}

// 打开 SteamVR 的按键绑定界面：由主进程部分执行
export function openBindings(): void {
  bus?.send(BINDINGS);
}
