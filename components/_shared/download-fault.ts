// 模型文件下载失败的原因：主进程部分写入状态、主窗口部分接收后收窄的格式；两侧共用，不依赖 Node。

import { isObject } from './util.ts';

// 磁盘空间不足；free、need 分别为剩余和所需字节数
export class DiskFull extends Error {
  readonly free: number;
  readonly need: number;

  constructor(free: number, need: number) {
    super(`not enough disk space: ${free} bytes free, ${need} needed`);
    this.free = free;
    this.need = need;
  }
}

// 磁盘空间不足时附带剩余和所需字节数，其他情况为错误信息
export type DownloadFault = { kind: 'disk'; free: number; need: number } | { kind: 'other'; text: string };

// 下载失败的原因 → 状态里的写法
export function downloadFault(e: Error | null): DownloadFault | null {
  if (!e) return null;
  return e instanceof DiskFull ? { kind: 'disk', free: e.free, need: e.need } : { kind: 'other', text: e.message };
}

// 从状态中读取的该字段；没有、不是这两种写法时为 null
export function readDownloadFault(v: unknown): DownloadFault | null {
  if (!isObject(v)) return null;
  if (v['kind'] === 'disk' && typeof v['free'] === 'number' && typeof v['need'] === 'number') return { kind: 'disk', free: v['free'], need: v['need'] };
  if (v['kind'] === 'other' && typeof v['text'] === 'string') return { kind: 'other', text: v['text'] };
  return null;
}
