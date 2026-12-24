// 三个百炼组件共用：密钥和接口地址(密钥、域名是提供 aliyun 服务的组件交出的设置)。

import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { exposedText } from '../../_shared/exposed.ts';
import { bailianUrls, type BailianUrls } from './endpoints.ts';

// 没填密钥时的日志和报错
export const NO_KEY = 'bailian api key not set';

// 没交出这两项、域名为空时抛出，组件加载失败；密钥可以为空，由各组件在调用时报错
export function bailianAccount(ctx: Pick<MainContext, 'exposed'>): { key: string; urls: BailianUrls } {
  return { key: exposedText(ctx, 'aliyun', 'apiKey'), urls: bailianUrls(exposedText(ctx, 'aliyun', 'domain')) };
}
