// 主窗口中的状态：主进程部分发布的状态(响应式)，以及发往主进程部分的操作。

import type { BusService, WindowContext } from '@konkon-lab/foxpanel-sdk';
import { keptState } from '../../_shared/window/remote-state.ts';
import { readState } from './state.ts';

export const SELF = 'yanuo.screen-translate';   // 本组件

const kept = keptState(readState);
export const { local } = kept;
let bus: BusService | null = null;

// 接上本组件的状态和总线(主窗口部分加载时)
export function connect(ctx: Pick<WindowContext, 'state' | 'bus'>): void {
  kept.connect(ctx.state);
  bus = ctx.bus;
}

// 发一条消息给主进程部分；接上之前不发
export function send(channel: string, data?: unknown): void {
  bus?.send(channel, data);
}
