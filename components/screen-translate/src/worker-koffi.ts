// 工作线程里的 koffi：组件装在数据文件夹里找不到程序的 node_modules，按主线程传入的地址加载程序自带的 koffi
import { workerData } from 'node:worker_threads';
import type koffiType from 'koffi';

const mod = await import((workerData as { koffi: string }).koffi) as { default: typeof koffiType };
export default mod.default;
