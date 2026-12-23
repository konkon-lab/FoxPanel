// 组件管理的约定：主窗口的服务 components，由预装的组件页提供，要 inject。组件树、显示名、安装流程和最近的错误，都是响应式的。

import type { ComponentRow } from '../src/shared/public/components.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import type { WindowTable } from '../src/shared/public/window.ts';

export interface ComponentTreeGroup {
  key: string;
  title: string;
  parent: string | null;   // 上级分组的 key；顶层的分组为 null
  rows: ComponentRow[];    // 直接在这个分组里的组件，不含里面的分组的
}
export interface PendingInstall {
  manifest: Manifest;
  code: boolean;              // 带代码
  replaces: string | null;    // 要替换的已装版本
}
export interface WindowComponentsService {
  readonly tree: readonly ComponentTreeGroup[];   // 组件页各级的全部分组，按树里从上到下的顺序(上级排在前面)
  nameOf(row: ComponentRow): string;              // 显示名(重命名过的优先)
  openComponent(id: string): void;                // 打开组件页并显示这个组件的详情
  openGroup(key: string): void;                   // 打开组件页并显示这个分组(key 取自 tree)
  // 组件详情里由别的组件放的各节：用 ctx.window.add 登记，Vue 组件拿到 props { id }(正在看的组件)；
  // order 小于 0 的在设置各节前面，其余在后面
  readonly sections: WindowTable;
  error: string;                                 // 最近一次操作的错误，空 = 没有
  readonly installMenu: readonly { key: string; label: string }[];   // 「安装组件」菜单
  install(key: string): void;                     // 选了菜单里的一项
  readonly pending: PendingInstall | null;        // 等确认的安装
  confirm(ok: boolean): Promise<void>;            // 确认或取消
}

declare module '../src/shared/public/window.ts' {
  interface WindowServices {
    components: WindowComponentsService;   // 要 inject
  }
}
