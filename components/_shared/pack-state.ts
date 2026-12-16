// 一组模型文件的下载情况：主进程部分写入状态(Library.progress 加上组名)、主窗口部分接收后收窄的格式；两侧共用，不依赖 Node。

import { isCount, isObject } from './util.ts';

// total 为全部文件的字节数，have 为已下载的字节数
export interface PackState<P extends string> {
  pack: P;
  total: number;
  have: number;
  ready: boolean;
  removable: boolean;   // 磁盘上存在仅属于该组的文件，可删除
}

// 状态中的各组；不是数组、有一组格式不对时为 null。isPack 判断组名
export function readPacks<P extends string>(v: unknown, isPack: (x: unknown) => x is P): PackState<P>[] | null {
  if (!Array.isArray(v)) return null;
  const packs: PackState<P>[] = [];
  for (const raw of v as readonly unknown[]) {
    if (!isObject(raw)) return null;
    const { pack, total, have, ready, removable } = raw;
    if (!isPack(pack) || !isCount(total) || !isCount(have) || typeof ready !== 'boolean' || typeof removable !== 'boolean') return null;
    packs.push({ pack, total, have, ready, removable });
  }
  return packs;
}
