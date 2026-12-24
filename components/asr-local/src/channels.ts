// 本组件各部分之间的总线频道，和收到之后的收窄；状态(LocalState)经 ctx.state 发布

import { isObject } from '../../_shared/util.ts';
import { isTier, type Tier } from './models.ts';

// 主窗口 → 主进程
export const MODELS = 'yanuo.asr-local/models';   // 对模型文件的操作(ModelsOp)

export type ModelsOp = { action: 'cancel' } | { action: 'download' | 'remove'; pack: Tier };

export function readModels(v: unknown): ModelsOp | null {
  if (!isObject(v)) return null;
  const { action, pack } = v;
  if (action === 'cancel') return { action };
  return (action === 'download' || action === 'remove') && isTier(pack) ? { action, pack } : null;
}
