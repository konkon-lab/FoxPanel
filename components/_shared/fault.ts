// 失败的原因：磁盘或显存的剩余空间不足、其他错误。主进程部分写入状态、主窗口部分接收后收窄的格式；两侧共用，不依赖 Node。

import { isObject } from './util.ts';

export type SpaceKind = 'disk' | 'memory';   // 磁盘、显存

// 剩余空间不足；free、need 分别为剩余和所需字节数
export class LowSpace extends Error {
  readonly kind: SpaceKind;
  readonly free: number;
  readonly need: number;

  constructor(kind: SpaceKind, free: number, need: number, message: string) {
    super(message);
    this.kind = kind;
    this.free = free;
    this.need = need;
  }
}

// 失败的原因在状态里的写法：K 的剩余空间不足时附带字节数，其他情况为错误文字
export type Fault<K extends SpaceKind> = { kind: K; free: number; need: number } | { kind: 'other'; text: string };

// 错误 → 状态里的写法
export const faultOf = <K extends SpaceKind>(kind: K, e: Error): Fault<K> =>
  (e instanceof LowSpace && e.kind === kind ? { kind, free: e.free, need: e.need } : { kind: 'other', text: e.message });

// 从状态中读取的原因；没有失败(null)时为 null，格式不对时为 undefined
export function readFault<K extends SpaceKind>(kind: K, v: unknown): Fault<K> | null | undefined {
  if (v === null) return null;
  if (!isObject(v)) return undefined;
  if (v['kind'] === kind && typeof v['free'] === 'number' && typeof v['need'] === 'number') return { kind, free: v['free'], need: v['need'] };
  return v['kind'] === 'other' && typeof v['text'] === 'string' ? { kind: 'other', text: v['text'] } : undefined;
}
