// 仪表盘的约定：主窗口的服务 dashboard 和清单 contributes.dashboard 的格式，由预装的仪表盘组件提供，服务要 inject。

import type { Text } from '../src/shared/public/base.ts';
import type { WindowTable } from '../src/shared/public/window.ts';

// 别的组件用 ctx.window.add 往 cards 里放卡片，area 是放在哪一列(left / right，没写为 left)，
// 同列按 order 从小到大；卡片要撑满剩余高度时自己设 flex: 1
export interface WindowDashboardService {
  readonly cards: WindowTable;
}

// 清单 contributes.dashboard：仪表盘上的快捷设置卡，列出组件自己的几个设置项；组件停用时也显示
export interface DashboardCard {
  title: Text;
  keys: string[];              // 卡片上列出的设置项(清单 config 里的键)
  area?: 'left' | 'right';     // 放在哪一列，没写为 left
  order?: number;              // 同列从小到大，和登记表 cards 里的卡片一起排，没写为 0
  toggle?: Text;               // 标题旁放组件的开关，这是开关的说明
  link?: boolean;              // 标题旁放「前往设置」
  grow?: boolean;              // 撑满所在列的剩余高度
}

declare module '../src/shared/public/window.ts' {
  interface WindowServices {
    dashboard: WindowDashboardService;   // 要 inject
  }
}
