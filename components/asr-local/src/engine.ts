// 识别引擎的接口：流式识别、断句、整句识别。实际实现在 sherpa.ts(原生库)，测试中使用模拟实现。
// 音频都是 16 kHz 单声道的浮点采样(-1 到 1)。

// 流式识别的一路：输入的音频随到随解码
export interface Streamer {
  accept(samples: Float32Array): void;
  text(): string;        // 本句目前已解码的文字
  endpoint(): boolean;   // 静音时长已达阈值，本句结束
  finish(): void;        // 音频输入结束，解码剩余部分
  reset(): void;         // 开始下一句
}

// 断句：从连续的音频里切出一句句人声
export interface Segmenter {
  accept(samples: Float32Array): void;
  take(): Float32Array[];   // 已经切出、还没取走的各句
  speaking(): boolean;      // 现在在一句人声里，这一句还没切出来
  flush(): void;            // 音频到此为止，还没切完的一句也切出来
  reset(): void;
}

// 整句识别：一句完整的音频出一句文字(带标点)
export interface Transcriber {
  transcribe(samples: Float32Array): string;
}

// 高精度、最高精度两档额外使用的两个模型
export interface Whole {
  segmenter: Segmenter;
  transcriber: Transcriber;
}

// 加载好的模型；whole 只有高精度、最高精度两档有
export interface Engine {
  streamer: Streamer;
  whole: Whole | null;
}
