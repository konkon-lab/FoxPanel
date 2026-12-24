// 测试用的 performance.now：时刻(毫秒)由测试推进，测试结束时还原。
import type { TestContext } from 'node:test';

export function fakeClock(t: TestContext): { now: number } {
  const clock = { now: 1000 };
  t.mock.method(performance, 'now', () => clock.now);
  return clock;
}
