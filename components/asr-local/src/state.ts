// 主进程部分经 ctx.state 发布、主窗口部分读取的状态：格式及读取时的收窄。两侧共用，本模块不依赖 Node。

import { readLibrary, type LibraryState } from '../../_shared/pack-state.ts';
import { isObject } from '../../_shared/util.ts';
import { isTier, type Tier } from './models.ts';

export interface LocalState {
  tier: Tier;                             // 设置中选定的档位
  library: LibraryState<Tier>;            // 各档位的模型文件
  engineFault: string | null;             // 识别线程不可用的原因(错误文字)；可用或未启动时为 null
}

// 读到的状态；有一项格式不对时为 null
export function readState(v: unknown): LocalState | null {
  if (!isObject(v)) return null;
  const { tier, engineFault } = v;
  const library = readLibrary(v['library'], isTier);
  if (!isTier(tier) || !library || (engineFault !== null && typeof engineFault !== 'string')) return null;
  return { tier, library, engineFault };
}
