// 翻译引擎的接口：加载好的模型。原生库的实现在 llama.ts，测试中使用模拟实现。

export interface Engine {
  // 回答一条提示词，返回全文；signal 中止时抛出它的原因，回答过长未能完整生成时抛出异常。同一时间只能有一条
  answer(prompt: string, signal: AbortSignal): Promise<string>;
  close(): Promise<void>;
}

// 加载 file 这个模型，用 threads 个线程
export type LoadEngine = (file: string, threads: number) => Promise<Engine>;
