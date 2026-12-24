// 共享库：宿主页面和页面组件 import 这些模块时不打包进各自的产物，由页面的 import map 指向 dist 中的同一文件。
// 打包脚本(scripts/build.ts、vite.config.ts)按这两张表设 external、生成库文件和各页面的 import map。

// 共享库文件所在的文件夹(相对 dist，/ 分隔)
export const LIB_DIR = 'host/lib';

// 主窗口能用的共享库：模块名 → LIB_DIR 下的文件名
export const WINDOW_LIBS = {
  vue: 'vue.js',
  'naive-ui': 'naive-ui.js',
  '@lucide/vue': 'lucide-vue.js',
  cordis: 'cordis.js',
  '@konkon-lab/foxpanel-window': 'window.js',
} as const;

export type LibName = keyof typeof WINDOW_LIBS;

// 面板页面、媒体页面、画布页面能用的共享库
export const PANEL_LIBS = { vue: WINDOW_LIBS.vue, cordis: WINDOW_LIBS.cordis } as const;

// 宿主交给组件进程的模块：组件的主进程代码和工作线程 import 它们时不打包进组件产物，使用程序自带的版本
// (cordis 使用 LIB_DIR 中与页面共用的文件，别的在程序的 node_modules 里)
export const HOST_LIBS = ['cordis', 'koffi', 'sherpa-onnx-node', 'node-llama-cpp'] as const;
