// VR 运行时的日志函数的类型；各部分写的行由 runtime.ts 发给主线程，记进运行日志。

import type { LogLevel } from '../shared/public/base.ts';

// 写一行：component 是这一行所属的组件(记在它名下)，运行时自己的为空串；level 不写时为 info
export type Log = (component: string, text: string, level?: LogLevel) => void;

// 同一个组件的同一句警告只写一次
export type WarnOnce = (component: string, text: string) => void;
