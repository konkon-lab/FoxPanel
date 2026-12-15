// 合成引擎的接口：加载好的一个模型能做什么。实际实现位于 qwen.ts(原生库)，测试中使用模拟实现。
// 音频都是 24 kHz 单声道的浮点采样(-1 到 1)。

import type { Language } from './text.ts';

export const RATE = 24_000;   // 采样率(Hz)

// 音色：从一段参考音频中提取，说话用的模型以其为参照进行合成
export interface Timbre {
  speaker: Float32Array;   // 说话人向量；长度由提取它的模型决定，更换模型规格后需重新提取
  codes: Int32Array;       // 参考音频的编码：每帧 codebooks 个
  frames: number;          // 参考音频有多少帧
  codebooks: number;       // 一帧有几个编码
  text: string;            // 参考音频对应的文本
}

// 让模型说一段话。voice：说话用的模型给音色，设计音色用的模型给描述
export interface Line {
  text: string;
  language: Language;
  voice: Timbre | string;
  frames: number;          // 最多生成的帧数
  seed: number;
  onAudio(): boolean;      // 生成新一段音频时调用；返回 false 时停止，本次视为失败
}

export interface Model {
  say(line: Line): Promise<Float32Array>;
  timbre(samples: Float32Array, text: string): Promise<Timbre>;   // 取音色，只有说话用的模型能做
  close(): Promise<void>;                                         // 释放模型及其占用的显存；此后不可再用
}

// 加载一个模型：talker、codec 是两个模型文件的路径
export type LoadModel = (talker: string, codec: string) => Promise<Model>;
