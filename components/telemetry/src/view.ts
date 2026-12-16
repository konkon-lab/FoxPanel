// 主窗口中的遥测状态：主进程部分推送的状态(响应式)。

import { remoteState } from '../../_shared/window/remote-state.ts';
import { GET, STATE } from './channels.ts';
import { readState } from './state.ts';

export const { local: telemetry, connect } = remoteState({ state: STATE, get: GET }, readState);
