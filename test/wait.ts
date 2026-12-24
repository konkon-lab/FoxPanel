// 等待条件成立。让出执行权和计时用的函数在本文件加载时取得，测试以 t.mock 替换计时器和时钟后仍为真实的函数。
import assert from 'node:assert/strict';

const LIMIT_MS = 15_000;   // 默认的等待上限(毫秒)：等待真实的文件操作时，系统负载较高可能需数秒

const nextTurn = setImmediate;
const now = performance.now.bind(performance);

// 每轮事件循环检查一次 ok，直至为真；超过 limit 毫秒仍为假则失败，失败信息附带 what：所等待的内容，或在失败时取当时状态的函数，默认为条件的源码
export async function until(ok: () => boolean, what: string | (() => string) = ok.toString(), limit = LIMIT_MS): Promise<void> {
  const end = now() + limit;
  while (!ok()) {
    if (now() > end) assert.fail(`等待 ${limit} 毫秒仍未成立：${typeof what === 'string' ? what : what()}`);
    await new Promise<void>(resolve => { nextTurn(resolve); });
  }
}

// 等待 read() 的值连续 quietMs 毫秒不变(例如一次改动引起的文件事件均已到达)
export async function untilUnchanged(read: () => number, quietMs = 800, limit = LIMIT_MS): Promise<void> {
  let last = read();
  let since = now();
  await until(() => {
    const value = read();
    if (value !== last) [last, since] = [value, now()];
    return now() - since >= quietMs;
  }, () => `值连续 ${quietMs} 毫秒不变，最近一次为 ${last}`, limit);
}
