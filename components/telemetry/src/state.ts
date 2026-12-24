// 遥测的状态：主进程部分发布，主窗口部分显示。是否发送的判断也位于此处。

import { isObject } from '../../_shared/util.ts';

export const DEFAULT_HEARTBEAT_MINUTES = 10;   // 心跳的初始间隔(分钟)，接收端给出间隔之前使用

// 心跳间隔(分钟)的收窄：1 至 15 的整数，其他值为 null
export function heartbeatMinutes(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 15 ? value : null;
}

// 不发送的原因
export const OFFS = [
  'unconfigured',   // 这个版本没有接收地址
  'dev',            // 从源码启动的程序
  'env',            // 已由环境变量 FOXPANEL_NO_TELEMETRY 或 DO_NOT_TRACK 关闭
  'disabled',       // 已在设置中关闭
] as const;
export type Off = typeof OFFS[number];

export interface TelemetryState {
  device: string;     // 设备标识
  session: string;    // 会话标识
  heartbeatMinutes: number;   // 当前心跳间隔(分钟)
  off: Off | null;    // 不发送的原因；null = 在发送
}

export interface Gate {
  endpoint: string;                                    // 接收地址
  packaged: boolean;                                   // 是安装包里的程序
  env: Readonly<Record<string, string | undefined>>;   // 环境变量
  enabled: boolean;                                    // 设置里的开关
}

// 环境变量是否视为启用：未设置、空、0、false 视为未启用
const isSet = (v: string | undefined): boolean => v !== undefined && v !== '' && v !== '0' && v.toLowerCase() !== 'false';

// 不发送的原因；都满足时为 null
export function whyOff(g: Gate): Off | null {
  if (!g.endpoint) return 'unconfigured';
  if (!g.packaged) return 'dev';
  if (isSet(g.env['FOXPANEL_NO_TELEMETRY']) || isSet(g.env['DO_NOT_TRACK'])) return 'env';
  if (!g.enabled) return 'disabled';
  return null;
}

const isOff = (v: unknown): v is Off => OFFS.some(o => o === v);

// 主进程部分经 ctx.state 发布的状态的收窄；有一项格式不对时为 null
export function readState(v: unknown): TelemetryState | null {
  if (!isObject(v)) return null;
  const { device, session, off } = v;
  const minutes = heartbeatMinutes(v['heartbeatMinutes']);
  if (typeof device !== 'string' || typeof session !== 'string' || minutes === null || (off !== null && !isOff(off))) return null;
  return { device, session, heartbeatMinutes: minutes, off };
}
