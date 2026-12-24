// 主进程部分发给主窗口部分的状态：格式和收到之后的收窄。两侧共用，本模块不依赖 Node。

import { readFault, type Fault } from '../../_shared/fault.ts';
import { readPacks, type PackState } from '../../_shared/pack-state.ts';
import { isObject } from '../../_shared/util.ts';
import { isTier, type Tier } from './models.ts';

export interface LocalState {
  tier: Tier;                             // 设置中选定的档位
  packs: PackState<Tier>[];               // 各档位的模型文件
  downloading: Tier | null;
  downloadFault: Fault<'disk'> | null;    // 最近一次下载失败的原因
  engineFault: string | null;             // 识别线程不可用的原因(错误文字)；可用或未启动时为 null
}

// 收到的状态；有一项格式不对时为 null
export function readState(v: unknown): LocalState | null {
  if (!isObject(v)) return null;
  const { tier, downloading, engineFault } = v;
  const packs = readPacks(v['packs'], isTier);
  if (!isTier(tier) || !packs || (downloading !== null && !isTier(downloading))) return null;
  const downloadFault = readFault('disk', v['downloadFault']);
  if (downloadFault === undefined || (engineFault !== null && typeof engineFault !== 'string')) return null;
  return { tier, packs, downloading, downloadFault, engineFault };
}
