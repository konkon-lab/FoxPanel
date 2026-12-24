// 主窗口中的状态：主进程部分发布的状态(响应式)，以及发往主进程部分的操作。

import type { ModelsOp } from '../../_shared/pack-state.ts';
import { ownMain } from '../../_shared/window/remote-state.ts';
import { MODELS } from './channels.ts';
import type { Tier } from './models.ts';
import { readState } from './state.ts';

export const SELF = 'yanuo.asr-local';   // 本组件

const main = ownMain(readState);
export const { local, connect } = main;

// 对模型文件的操作
export const act = (op: ModelsOp<Tier>): void => main.send(MODELS, op);
