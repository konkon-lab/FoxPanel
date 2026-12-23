// 市场的约定：主窗口的服务 market，由预装的市场组件提供，要 inject。

export interface WindowMarketService {
  open(): void;   // 打开市场页
}

declare module '../src/shared/public/window.ts' {
  interface WindowServices {
    market: WindowMarketService;   // 要 inject
  }
}
