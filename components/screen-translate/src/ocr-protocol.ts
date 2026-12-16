// 主进程部分和识别文字的工作线程之间的消息。job 是主进程部分给一次识别起的编号(每次加 1)。

import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Enhance } from './settings.ts';

// 工作线程启动时获得的参数
export interface Setup {
  koffi: string;     // 程序自带的 koffi 模块的地址(file://)：组件装在数据文件夹里，找不到程序的 node_modules
  dll: string;       // onnxruntime.dll 的路径
  threads: number;   // 一个模型里用的线程数
  gpu: boolean;      // 模型在显卡上运行
}

// 一行文字的四个角，输入图的像素：[左上 x, 左上 y, 右上 x, 右上 y, 右下 x, 右下 y, 左下 x, 左下 y]。
// 从它在图里的左上角起顺时针排，竖排的一行也一样；上边是较平的那一对边(和水平方向的夹角不超过 45°)里靠上的一条
export type Quad = readonly [number, number, number, number, number, number, number, number];

// 四个角的像素，次序同 Quad
export const cornersOf = (q: Quad): [number, number][] => [[q[0], q[1]], [q[2], q[3]], [q[4], q[5]], [q[6], q[7]]];

// 识别出的一行
export interface Line {
  quad: Quad;
  text: string;
  score: number;   // 各字的置信度的平均，0–1
  rtl: boolean;    // 这一行的文字从右往左写
}

// 一组模型：三个文件的绝对路径，和它认的文字的写法
export interface Reader {
  det: string;    // 检测模型
  rec: string;    // 识别模型
  dict: string;   // 识别模型的字典
  rtl: boolean;   // 它认的文字从右往左写
}

export type ToWorker =
  | { kind: 'read'; job: number; bitmap: Bitmap; reader: Reader; enhance: Enhance }   // enhance：识别前对位图执行的处理项
  | { kind: 'cancel'; job: number }
  | { kind: 'unload' }                                                            // 释放已加载的模型
  | { kind: 'close' };                                                            // 释放模型和运行库，线程退出；排队中的识别不再执行

export type FromWorker =
  | { kind: 'ready'; version: string }                                            // 运行库加载好了，它的版本号
  | { kind: 'broken'; error: string }                                             // 运行库加载不了
  | { kind: 'noGpu'; error: string }                                              // 模型在显卡上加载不了(error 是原因)，这个线程之后加载的模型都用处理器；最多一次
  | { kind: 'lines'; job: number; lines: Line[]; detMs: number; recMs: number }   // 一次识别的结果，检测和识别各用了多少毫秒
  | { kind: 'failed'; job: number; error: string }
  | { kind: 'unloaded' }
  | { kind: 'closed'; error: string | null };                                     // 模型和运行库已释放(error 为释放时的错误)，线程随后退出
