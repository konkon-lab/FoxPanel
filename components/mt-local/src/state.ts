// 主进程部分发送给主窗口部分的状态：格式及接收后的收窄。两侧共用，此处不依赖 Node。

import { readFault, type Fault } from '../../_shared/fault.ts';
import { isObject } from '../../_shared/util.ts';

export interface LocalState {
  total: number;                          // 模型文件的字节数
  have: number;                           // 已下载的字节数
  ready: boolean;                         // 已下载完整
  removable: boolean;                     // 磁盘上存在模型文件(已下载完成或部分下载的)，可删除
  downloading: boolean;
  downloadFault: Fault<'disk'> | null;    // 最近一次下载失败的原因
  engineFault: string | null;             // 最近一次加载失败的原因(错误文字)
}

// 总线上收到的状态；有一项格式不对时为 null
export function readState(v: unknown): LocalState | null {
  if (!isObject(v)) return null;
  const { total, have, ready, removable, downloading, engineFault } = v;
  if (typeof total !== 'number' || typeof have !== 'number' || typeof ready !== 'boolean' || typeof removable !== 'boolean' || typeof downloading !== 'boolean') return null;
  const downloadFault = readFault('disk', v['downloadFault']);
  if (downloadFault === undefined || (engineFault !== null && typeof engineFault !== 'string')) return null;
  return { total, have, ready, removable, downloading, downloadFault, engineFault };
}
