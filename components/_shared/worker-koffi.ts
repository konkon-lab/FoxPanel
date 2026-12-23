// 工作线程里的 koffi：组件装在数据文件夹里找不到程序的 node_modules，按主线程传入的地址加载程序自带的 koffi。
// 只能由工作线程的代码导入；主线程一侧只用 KoffiSetup 的类型

import { workerData } from 'node:worker_threads';
import type koffiType from 'koffi';

// 线程启动时获得的参数里的一项
export interface KoffiSetup {
  koffi: string;   // 程序自带的 koffi 模块的地址(file://)
}

const mod = await import((workerData as KoffiSetup).koffi) as { default: typeof koffiType };
export default mod.default;
