import test from 'node:test';
import assert from 'node:assert/strict';
import { until } from './wait.ts';

test('等待条件成立：已成立时立即返回，否则每轮事件循环检查一次', async () => {
  let checks = 0;
  await until(() => ++checks === 1);
  assert.equal(checks, 1);
  await until(() => ++checks === 4);
  assert.equal(checks, 4);
});

test('等待条件成立：超过上限时失败，信息附带所等待的内容，未给出时为条件的源码', async () => {
  await assert.rejects(until(() => false, '文件已删除', 20), { message: '等待 20 毫秒仍未成立：文件已删除' });
  await assert.rejects(until(() => false, undefined, 20), { message: '等待 20 毫秒仍未成立：() => false' });
});

test('等待条件成立：测试替换计时器和时钟后仍能等到真实的事件，也仍会超时', async t => {
  let done = false;
  setTimeout(() => { done = true; }, 10);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'setImmediate', 'Date'] });
  t.mock.method(performance, 'now', () => 0);
  await until(() => done, '真实的定时器');
  await assert.rejects(until(() => false, '不会发生的事', 20), /不会发生的事/);
});
