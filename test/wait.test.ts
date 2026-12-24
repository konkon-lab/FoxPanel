import test from 'node:test';
import assert from 'node:assert/strict';
import { until, untilUnchanged } from './wait.ts';

test('等待条件成立：已成立时立即返回，否则每轮事件循环检查一次', async () => {
  let checks = 0;
  await until(() => ++checks === 1);
  assert.equal(checks, 1);
  await until(() => ++checks === 4);
  assert.equal(checks, 4);
});

test('等待条件成立：超过上限时失败，信息附带所等待的内容或失败时的状态，均未给出时为条件的源码', async () => {
  await assert.rejects(until(() => false, '文件已删除', 20), { message: '等待 20 毫秒仍未成立：文件已删除' });
  await assert.rejects(until(() => false, undefined, 20), { message: '等待 20 毫秒仍未成立：() => false' });
  let checks = 0;
  await assert.rejects(until(() => ++checks < 0, () => `已检查 ${checks > 1 ? '多次' : '一次'}`, 20), { message: '等待 20 毫秒仍未成立：已检查 多次' });
});

test('等待值不变：值每次变化后重新计时，连续一段时间不变时返回；一直变化时失败', async () => {
  let reads = 0;
  let last = 0;   // 最后一次变化的时间：前五次读取的值各不相同，此后不变
  await untilUnchanged(() => {
    if (++reads === 5) last = performance.now();
    return Math.min(reads, 5);
  }, 30);
  assert.ok(last > 0 && performance.now() - last >= 30);
  await assert.rejects(untilUnchanged(() => ++reads, 1000, 30), /^AssertionError.*值连续 1000 毫秒不变，最近一次为 \d+/);
});

test('等待条件成立：测试替换计时器和时钟后仍能等到真实的事件，也仍会超时', async t => {
  let done = false;
  setTimeout(() => { done = true; }, 10);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'setImmediate', 'Date'] });
  t.mock.method(performance, 'now', () => 0);
  await until(() => done, '真实的定时器');
  await assert.rejects(until(() => false, '不会发生的事', 20), /不会发生的事/);
});
