// 代替 koffi：放进 CommonJS 的模块缓存，源码里经 createRequire 加载 koffi 时取得的就是它。
// 须在被测的代码第一次调用原生函数之前调用；用静态导入取 koffi 的模块不受影响

import Module, { createRequire } from 'node:module';

export interface FakeKoffi {
  load(file: string): { func(proto: string): (...args: unknown[]) => unknown };
}

export function useFakeKoffi(koffi: FakeKoffi): void {
  const require = createRequire(import.meta.url);
  const file = require.resolve('koffi');
  const entry = new Module(file);
  entry.exports = koffi;
  entry.loaded = true;
  require.cache[file] = entry;
}
