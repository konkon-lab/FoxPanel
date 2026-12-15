// 使用 node-llama-cpp 运行模型，仅使用处理器，显卡资源保留给游戏；模块由宿主提供(程序自带的版本)，加载模型时才载入原生库。

import type { LoadEngine } from './engine.ts';

const CONTEXT_TOKENS = 2048;     // 提示词与回答合计的 token 上限
const ANSWER_TOKENS = 1024;      // 回答的 token 上限
const REPEAT_PENALTY = 1.05;     // 模型发布方给的重复惩罚

export const llamaEngine: LoadEngine = async (file, threads) => {
  const { getLlama, LlamaChatSession, LlamaLogLevel, resolveChatWrapper } = await import('node-llama-cpp');
  // 仅使用随附的二进制文件，不下载源码、不编译
  const llama = await getLlama({ gpu: false, build: 'never', skipDownload: true, progressLogs: false, logLevel: LlamaLogLevel.error });
  try {
    const model = await llama.loadModel({ modelPath: file });
    const context = await model.createContext({ contextSize: CONTEXT_TOKENS, threads });
    const contextSequence = context.getSequence();
    const chatWrapper = resolveChatWrapper(model);
    return {
      async answer(prompt, signal) {
        // 每句使用新会话，不沿用前一句的上下文
        const session = new LlamaChatSession({ contextSequence, chatWrapper, autoDisposeSequence: false });
        try {
          const { responseText, stopReason } = await session.promptWithMeta(prompt, {
            signal, temperature: 0, maxTokens: ANSWER_TOKENS, repeatPenalty: { penalty: REPEAT_PENALTY },
          });
          if (stopReason === 'maxTokens') throw new Error('the translation is too long');
          return responseText;
        } finally {
          session.dispose();
        }
      },
      close: () => llama.dispose(),
    };
  } catch (e) {
    await llama.dispose();
    throw e;
  }
};
