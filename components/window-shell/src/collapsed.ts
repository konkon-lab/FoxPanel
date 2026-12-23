// 侧栏是否收起：保存在本组件的数据里，下次启动时沿用；没有保存过时收起。

import { ref, watch } from 'vue';
import type { WindowContext } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';

const KEY = 'collapsed';   // 组件数据里的键

export const collapsed = ref(true);

// 读出保存的状态，之后每次改变时保存，ctx 卸载时停止；读取、保存失败时记一行警告，不影响显示
export async function keepCollapsed(ctx: WindowContext): Promise<void> {
  try {
    const saved = await ctx.storage.get(KEY);
    if (typeof saved === 'boolean') collapsed.value = saved;
  } catch (e) {
    ctx.log(`sidebar state load failed: ${errorText(e)}`, 'warn');
  }
  ctx.effect(() => watch(collapsed, v => {
    ctx.storage.set(KEY, v).catch((e: unknown) => ctx.log(`sidebar state save failed: ${errorText(e)}`, 'warn'));
  }));
}
