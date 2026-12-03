// DeepSeek 三个组件共用：接口地址，从组件设置里取密钥(密钥是 DeepSeek 组件的设置，核心并进 requires 它的组件的设置里)。

const HOST = 'https://api.deepseek.com';
export const CHAT_URL = `${HOST}/chat/completions`;   // 对话(翻译用)
export const TTS_URL = `${HOST}/v1/tools/tts`;        // 语音合成
export const ASR_URL = `${HOST}/v1/tools/asr`;        // 语音识别

// 没填密钥时的日志和报错
export const NO_KEY = 'deepseek api key not set';

export const deepseekKey = (config: Record<string, unknown>): string => String(config['apiKey'] ?? '');
