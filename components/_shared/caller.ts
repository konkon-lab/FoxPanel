// 远程服务的提供侧对调用者的判断：只接受主进程组件的调用时用。

import type { Caller } from '@konkon-lab/foxpanel-sdk';

// 等待结果的调用并非来自主进程组件时返回的错误
export const PROCESS_ONLY = '仅接受主进程组件的调用';

// 调用是主进程组件发的(面板页面、媒体页面发的不算)
export const fromProcess = (caller: Caller): boolean => caller.where === 'process';
