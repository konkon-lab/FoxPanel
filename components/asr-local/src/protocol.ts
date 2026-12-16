// 主进程部分和工作线程之间的消息。run 是主进程部分给一次识别起的编号(每次加 1)。

import type { Tier } from './models.ts';

// 工作线程启动时获得的参数
export interface Setup {
  runtime: string;   // 程序自带的 sherpa-onnx-node 模块的地址(file://)：组件装在数据文件夹里，找不到程序的 node_modules
  dir: string;       // 模型文件夹
  tier: Tier;
  threads: number;   // 识别用的线程数
}

export type ToWorker =
  | { kind: 'begin'; run: number }
  | { kind: 'audio'; run: number; pcm: Uint8Array }   // 16 kHz 单声道 16 位 PCM
  | { kind: 'end'; run: number }
  | { kind: 'cancel'; run: number }
  | { kind: 'close' };                                 // 不再接收消息，线程退出

export type FromWorker =
  | { kind: 'ready'; ms: number }                                    // 模型加载好了，用了多少毫秒
  | { kind: 'broken'; error: string }                                // 模型加载不了
  | { kind: 'text'; run: number; text: string; final: boolean }     // 一条结果
  | { kind: 'done'; run: number };                                   // 这一次结束或取消处理完了，不再有它的结果
