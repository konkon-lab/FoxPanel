// 主窗口中的状态：主进程部分发布的状态(响应式)，以及发往主进程部分的操作。

import { remoteState } from '../../_shared/window/remote-state.ts';
import { GET, MODELS, STATE } from './channels.ts';
import { readState } from './state.ts';

export const SELF = 'yanuo.mt-local';   // 本组件

const remote = remoteState({ state: STATE, get: GET }, readState);
export const { local, connect } = remote;

// 对模型文件的操作，发给主进程部分
export function act(action: 'download' | 'cancel' | 'remove'): void {
  remote.send(MODELS, { action });
}
