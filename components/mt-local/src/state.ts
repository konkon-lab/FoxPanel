// 主进程部分经 ctx.state 发布、主窗口部分读取的状态：格式及读取时的收窄；模型的闲置时限。两侧共用，此处不依赖 Node。

import { readLibrary, type LibraryState } from '../../_shared/pack-state.ts';
import { isObject } from '../../_shared/util.ts';

export type Pack = 'model';          // 唯一的一组模型文件
export const PACK: Pack = 'model';
export const isPack = (v: unknown): v is Pack => v === PACK;

export const IDLE_MINUTES = 10;      // 闲置超过此时长后释放模型(分钟)

export interface LocalState {
  library: LibraryState<Pack>;       // 模型文件
  engineFault: string | null;        // 最近一次加载失败的原因(错误文字)
}

// 读到的状态；有一项格式不对时为 null
export function readState(v: unknown): LocalState | null {
  if (!isObject(v)) return null;
  const library = readLibrary(v['library'], isPack);
  const { engineFault } = v;
  if (!library || (engineFault !== null && typeof engineFault !== 'string')) return null;
  return { library, engineFault };
}
