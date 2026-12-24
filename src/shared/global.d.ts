// 主窗口里 window.fox 的全局声明：preload 暴露的接口。面板页面、媒体页面、画布页面的 window.fox 是 PageApi，由页面宿主自己收窄(src/panel/services.ts)。

import type { FoxApi } from './public/fox.ts';

declare global {
  interface Window {
    fox: FoxApi;
  }
}
