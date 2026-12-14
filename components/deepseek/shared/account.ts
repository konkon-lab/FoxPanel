// DeepSeek 三个组件共用：接口地址和密钥(密钥是提供 deepseek 服务的组件交出的设置)。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { exposedText } from '../../_shared/exposed.ts';

const HOST = 'https://api.deepseek.com';
export const CHAT_URL = `${HOST}/chat/completions`;   // 对话(翻译用)
export const TTS_URL = `${HOST}/v1/tools/tts`;        // 语音合成
export const ASR_URL = `${HOST}/v1/tools/asr`;        // 语音识别

// 没填密钥时的日志和报错
export const NO_KEY = 'deepseek api key not set';

export const deepseekKey = (ctx: Pick<MainContext, 'exposed'>): string => exposedText(ctx, 'deepseek', 'apiKey');
