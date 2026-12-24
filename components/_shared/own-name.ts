// 本组件显示的名字(清单的 name)，用作状态栏项的名字。

import type { MainContext, Text } from '@konkon-lab/foxpanel-sdk';

// 从应用信息里按本组件的 id 取，没有时抛出。在组件加载时取一次：被移除的组件卸载期间，应用信息里已没有它
export function ownName(ctx: Pick<MainContext, 'id' | 'app'>): Text {
  const own = ctx.app.info.components.find(c => c.id === ctx.id);
  if (!own) throw new Error(`${ctx.id} is not in the app info`);
  return own.name;
}
