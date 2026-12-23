// 往组件详情里放内容(组件管理的 components 服务里的登记表 sections)；打包时内联，每个组件各有一份。
import type { WindowContext, WindowEntry } from '@konkon-lab/foxpanel-sdk';

// 登记组件详情里的几节，每节的组件拿到 props { id }(正在看的组件)；order 小于 0 的在设置各节前面。
// 组件管理没有启用时不登记；它重新加载后再登记一次，同一节替换原来的
export function addSections(ctx: WindowContext, ...entries: WindowEntry[]): void {
  ctx.inject(['components'], inner => {
    const sub = inner as WindowContext;
    for (const e of entries) sub.window.add(sub.components.sections, e);
  });
}
