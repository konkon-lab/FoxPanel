// 测试夹具共用：程序版本，和夹具的包根清单写的适用范围。

import { SDK_SINCE } from '../src/main/components/sdk-range.ts';
import { SDK_PACKAGE } from '../src/shared/market.ts';

export const APP = SDK_SINCE;
export const SDK = `^${APP}`;

// npm 包的 package.json 里写适用范围的字段；默认适用于 APP
export const peers = (range: unknown = SDK): { peerDependencies: Record<string, unknown> } => ({ peerDependencies: { [SDK_PACKAGE]: range } });
