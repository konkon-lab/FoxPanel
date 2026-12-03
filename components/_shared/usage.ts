// 按量计费的组件记用量：经用量组件提供的 usage 服务，它关着时不记。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';

// 记一笔用量；cost 为 undefined = 不知道价格。要传调用方组件自己的 ctx，用量服务按它认出是哪个组件
export function recordUsage(ctx: MainContext, item: string, amount: Record<string, number>, cost: number | undefined): void {
  ctx.get('usage')?.add(cost === undefined ? { item, amount } : { item, amount, cost });
}
