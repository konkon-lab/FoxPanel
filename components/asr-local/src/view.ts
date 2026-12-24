// 主窗口中的状态：主进程部分发布的状态(响应式)，以及发往主进程部分的操作。

import type { BusService, WindowContext } from '@konkon-lab/foxpanel-sdk';
import type { ModelsOp } from '../../_shared/pack-state.ts';
import { keptState } from '../../_shared/window/remote-state.ts';
import { MODELS } from './channels.ts';
import type { Tier } from './models.ts';
import { readState } from './state.ts';

export const SELF = 'yanuo.asr-local';   // 本组件

const kept = keptState(readState);
export const { local } = kept;
let bus: BusService | null = null;

// 接上本组件的状态和总线(主窗口部分加载时)
export function connect(ctx: Pick<WindowContext, 'state' | 'bus'>): void {
  kept.connect(ctx.state);
  bus = ctx.bus;
}

// 对模型文件的操作，发给主进程部分；接上之前不发
export function act(op: ModelsOp<Tier>): void {
  bus?.send(MODELS, op);
}
