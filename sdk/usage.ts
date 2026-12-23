// 用量的约定：主进程组件的服务 usage(记一笔)、主窗口的服务 usage(读账本)和账本的格式，由预装的用量组件提供。

import type { Text } from '../src/shared/public/base.ts';

// 一项的累计：各用量、次数、费用；cost 为 null = 有用量但不知道价格
export interface UsageTotal {
  amount: Record<string, number>;
  calls: number;
  cost: number | null;
}

// 清单 contributes.usage：记用量的组件的币种和各用量的单位名
export interface UsageDecl {
  currency: string;                 // 币种代码，三个大写字母
  units: Record<string, Text>;      // 用量名(字母开头，字母、数字和 _) → 单位名；calls 是用量组件自动记的次数
}

// 组件记的一笔
export interface UsageEntry {
  item: string;                     // 项，一般是模型名
  amount: Record<string, number>;   // 用量名(UsageDecl.units 里的键) → 数量
  cost?: number;                    // 这一笔的费用，不知道价格时不写
}

// 用量账本：日期(YYYY-MM-DD) → 组件 id → 项(item) → 累计
export type UsageBook = Record<string, Record<string, Record<string, UsageTotal>>>;

// 记一笔，按天、按项汇总，主窗口在组件详情里显示；用量单位和币种写在清单的 contributes.usage 里(UsageDecl)。
// 用量组件没开时没有这个服务，记用量的组件在清单写 requires: { "usage": { "optional": true } }，用 ctx.get('usage')?.add(...)
export interface UsageService {
  add(entry: UsageEntry): void;
}

// 主窗口里的用量账本：响应式
export interface WindowUsageService {
  readonly book: UsageBook;
}

declare module '../src/shared/public/main.ts' {
  interface MainServices {
    usage: UsageService;
  }
}

declare module '../src/shared/public/window.ts' {
  interface WindowServices {
    usage: WindowUsageService;   // 要 inject
  }
}
