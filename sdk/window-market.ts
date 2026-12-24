// 市场的约定：主窗口的服务 market，由预装的市场组件提供，要 inject。

export interface WindowMarketService {
  open(name?: string): void;   // 打开市场页；name 是 npm 包名，给出时搜索框填入它，列表只显示匹配的包，不给时列出全部
}

declare module '../src/shared/public/window.ts' {
  interface WindowServices {
    market: WindowMarketService;   // 要 inject
  }
}
