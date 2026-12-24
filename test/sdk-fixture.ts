// 测试夹具共用：程序版本，和夹具的包根清单写的适用范围。

import { SDK_SINCE } from '../src/main/components/sdk-range.ts';

export const APP = SDK_SINCE;
export const SDK = `^${APP}`;
