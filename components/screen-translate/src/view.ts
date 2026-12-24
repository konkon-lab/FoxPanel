// 主窗口中的状态：主进程部分发布的状态(响应式)，以及发往主进程部分的操作。

import { ownMain } from '../../_shared/window/remote-state.ts';
import { readState } from './state.ts';

export const SELF = 'yanuo.screen-translate';   // 本组件

export const { local, connect, send } = ownMain(readState);
