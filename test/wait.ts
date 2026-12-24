// 等待条件成立。让出执行权和计时用的函数在本文件加载时取得，测试以 t.mock 替换计时器和时钟后仍为真实的函数。
import assert from 'node:assert/strict';

const LIMIT_MS = 15_000;   // 默认的等待上限(毫秒)：等待真实的文件操作时，系统负载较高可能需数秒

const nextTurn = setImmediate;
const now = performance.now.bind(performance);

// 每轮事件循环检查一次 ok，直至为真；超过 limit 毫秒仍为假则失败，失败信息附带 what(所等待的内容，默认为条件的源码)
export async function until(ok: () => boolean, what = ok.toString(), limit = LIMIT_MS): Promise<void> {
  const end = now() + limit;
  while (!ok()) {
    if (now() > end) assert.fail(`等待 ${limit} 毫秒仍未成立：${what}`);
    await new Promise<void>(resolve => { nextTurn(resolve); });
  }
}
