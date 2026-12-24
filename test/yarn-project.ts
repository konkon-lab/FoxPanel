// 测试共用：一个组件项目(只读写项目文件；起 yarn 时抛出异常)。

import assert from 'node:assert/strict';
import { Yarn } from '../src/main/components/yarn.ts';
import type { Log } from '../src/main/logs.ts';
import { ManualClock } from './manual-clock.ts';

export const projectAt = (dir: string, log: Log): Yarn => new Yarn({
  dir, yarn: 'yarn.cjs', fork: () => assert.fail('不应运行 yarn'), registry: () => 'https://example.com', scripts: () => false,
  setTimer: new ManualClock().setTimer, log,
});
