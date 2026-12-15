// 主进程部分和主窗口部分共用的类型，本文件不依赖 Node。

export type Size = '1.7b' | '0.6b';      // 说话用的模型的大小
export const SIZES: readonly Size[] = ['1.7b', '0.6b'];

export type Pack = 'speak' | 'design';   // 一组一起下载、一起加载的模型：说话用的、设计音色用的
export const PACKS: readonly Pack[] = ['speak', 'design'];
