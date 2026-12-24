// 一个文件夹里几组模型文件的状态和对它们的操作：主进程部分的 Library 给出状态、执行操作，主窗口部分的「模型文件」一节显示和发出。
// 格式和接收后的收窄由两侧共用，不依赖 Node。isPack 判断组名。

import { readFault, type Fault } from './fault.ts';
import { isCount, isObject } from './util.ts';

// 一组的进度：total 为全部文件的字节数，have 为已下载的字节数
export interface PackProgress {
  total: number;
  have: number;
  ready: boolean;
  removable: boolean;   // 磁盘上存在仅属于该组的文件(已完成或未完成的下载)，可删除
}

export interface PackState<P extends string> extends PackProgress {
  pack: P;
}

export interface LibraryState<P extends string> {
  packs: PackState<P>[];
  downloading: P | null;                  // 正在下载的一组
  downloadFault: Fault<'disk'> | null;    // 最近一次下载失败的原因
}

// 对模型文件的操作：停止正在进行的下载，下载或删除一组
export type ModelsOp<P extends string> = { action: 'cancel' } | { action: 'download' | 'remove'; pack: P };

// 已下载的百分比，向下取整
export const percentOf = (p: PackProgress): number => Math.floor((100 * p.have) / p.total);

function readPack<P extends string>(v: unknown, isPack: (x: unknown) => x is P): PackState<P> | null {
  if (!isObject(v)) return null;
  const { pack, total, have, ready, removable } = v;
  if (!isPack(pack) || !isCount(total) || !isCount(have) || typeof ready !== 'boolean' || typeof removable !== 'boolean') return null;
  return { pack, total, have, ready, removable };
}

// 收到的状态；有一项格式不对时为 null
export function readLibrary<P extends string>(v: unknown, isPack: (x: unknown) => x is P): LibraryState<P> | null {
  if (!isObject(v) || !Array.isArray(v['packs'])) return null;
  const packs = v['packs'].map((p: unknown) => readPack(p, isPack)).filter(p => p !== null);
  const { downloading } = v;
  const downloadFault = readFault('disk', v['downloadFault']);
  if (packs.length !== v['packs'].length || (downloading !== null && !isPack(downloading)) || downloadFault === undefined) return null;
  return { packs, downloading, downloadFault };
}

// 收到的操作；格式不对时为 null
export function readModelsOp<P extends string>(v: unknown, isPack: (x: unknown) => x is P): ModelsOp<P> | null {
  if (!isObject(v)) return null;
  const { action, pack } = v;
  if (action === 'cancel') return { action };
  return (action === 'download' || action === 'remove') && isPack(pack) ? { action, pack } : null;
}
