// 主窗口中的遥测状态：主进程部分发布的状态(响应式)。

import { keptState } from '../../_shared/window/remote-state.ts';
import { readState } from './state.ts';

export const { local: telemetry, connect } = keptState(readState);
