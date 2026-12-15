// 识别流程用到的模型和字典，按文件路径取；测试中使用模拟实现。

import type { Net } from './ort.ts';

export interface Nets {
  net(file: string): Net;                  // 该路径的模型；首次使用时加载，无法加载时抛出
  dict(file: string): readonly string[];   // 这个路径的字典，一行一项；读不了时抛出
  unload(): void;                          // 释放已加载的全部模型和字典
  close(): void;                           // 释放全部模型、字典和运行库；之后不可再用
}
