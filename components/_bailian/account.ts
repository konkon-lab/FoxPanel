// 三个百炼组件共用：从组件设置里取密钥和接口地址(密钥、域名是阿里云组件的设置，核心并进 requires 它的组件的设置里)。

import { bailianUrls, type BailianUrls } from './endpoints.ts';

// 没填密钥时的日志和报错
export const NO_KEY = 'bailian api key not set';

export function bailianAccount(config: Record<string, unknown>): { key: string; urls: BailianUrls } {
  return { key: String(config['apiKey'] ?? ''), urls: bailianUrls(String(config['domain'] ?? '')) };
}
