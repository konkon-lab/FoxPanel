// 别的组件在清单 contributes 里给本组件的数据不合格时记进运行日志。

import { watch } from 'vue';
import type { WindowContext } from '@konkon-lab/foxpanel-sdk';

// what 是数据的叫法，invalid 给出数据不合格的组件 id(响应式)；每个 id 出现时记一行
export function logInvalid(ctx: WindowContext, what: string, invalid: () => readonly string[]): void {
  let known: readonly string[] = [];
  ctx.effect(() => watch(invalid, ids => {
    for (const id of ids) if (!known.includes(id)) ctx.log(`invalid ${what}: ${id}`, 'error');
    known = ids;
  }, { immediate: true }));
}
