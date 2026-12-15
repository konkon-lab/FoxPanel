// 一次识别的流程：把送来的音频交给引擎，出半句和整句。
// 即时档：半句和整句都来自流式识别，静音时长达到阈值即视为一句结束。
// 高精度、最高精度两档：半句来自流式识别；断句切出一句后交给整句识别，结果作为整句(它是空的时用流式识别到的文字)。
// 流式识别已输出文字、断句未判定为一句人声(极短的声音)时，静音达到阈值后以流式识别的文字作为整句。

import type { Engine, Whole } from './engine.ts';

// 一次识别接收的输入
export interface Flow {
  audio(samples: Float32Array): void;
  end(): void;      // 说话结束：输出剩余结果
  cancel(): void;   // 取消本次识别
}

// 出一条结果：final = 说完的一句
export type Emit = (text: string, final: boolean) => void;

// 16 位小端 PCM → 浮点采样；末尾不足一个采样的字节予以丢弃
export function samplesOf(pcm: Uint8Array): Float32Array {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = new Float32Array(pcm.byteLength >> 1);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

// 开始一次识别；引擎同一时间只给一次识别用
export function startFlow(engine: Engine, emit: Emit): Flow {
  const { streamer, whole } = engine;
  let shown = '';   // 发出去的最近一条半句

  streamer.reset();
  whole?.segmenter.reset();

  // 流式识别到的文字有变化时作为半句发出去
  const partial = (): string => {
    const text = streamer.text();
    if (text !== shown) {
      shown = text;
      if (text) emit(text, false);
    }
    return text;
  };

  // 这一句说完：发整句，流式识别开始下一句
  const sentence = (text: string): void => {
    if (text) emit(text, true);
    streamer.reset();
    shown = '';
  };

  // 断句切出的各句交给整句识别；返回切出了几句
  const segments = (parts: Whole): number => {
    const taken = parts.segmenter.take();
    for (const samples of taken) sentence(parts.transcriber.transcribe(samples).trim() || streamer.text());
    return taken.length;
  };

  return {
    audio(samples) {
      streamer.accept(samples);
      const text = partial();
      if (whole) {
        whole.segmenter.accept(samples);
        // 断句处于一句人声中时等待其切分完成，以避免同一句重复输出
        if (!segments(whole) && !whole.segmenter.speaking() && streamer.endpoint()) sentence(text);
      } else if (streamer.endpoint()) sentence(text);
    },
    // 有断句的两档中，断句未切出最后一句而流式识别有文字时，采用流式识别的结果
    end() {
      streamer.finish();
      const text = partial();
      if (whole) {
        whole.segmenter.flush();
        if (!segments(whole)) sentence(text);
        whole.segmenter.reset();
      } else sentence(text);
    },
    cancel() {
      streamer.reset();
      whole?.segmenter.reset();
    },
  };
}
