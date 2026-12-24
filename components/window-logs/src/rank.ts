// 日志等级：设置里能选的等级和严重程度的比较；主进程部分和页面都用。
import type { LogLevel } from '@konkon-lab/foxpanel-sdk';

// 严重程度，大的更严重
const RANK: Record<LogLevel, number> = { info: 0, warn: 1, error: 2 };

// 设置 level 能选的记录等级
export const LEVELS: readonly LogLevel[] = ['info', 'warn', 'error'];

// level 是否不低于 min
export const atLeast = (level: LogLevel, min: LogLevel): boolean => RANK[level] >= RANK[min];
