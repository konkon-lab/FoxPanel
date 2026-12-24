import test from 'node:test';
import assert from 'node:assert/strict';
import { shallowRef } from 'vue';
import { ownMain } from '../components/_shared/window/remote-state.ts';

// 收窄：带 n 的对象
const read = (v: unknown): { n: number } | null => (typeof v === 'object' && v !== null && 'n' in v && typeof v.n === 'number' ? { n: v.n } : null);

// 本组件的状态和总线：value 为主进程部分发布的值，sent 为发出的消息
function services(first: unknown = null) {
  const value = shallowRef<unknown>(first);
  const sent: [string, unknown][] = [];
  const bus = { on: () => assert.fail('不监听总线'), send: (channel: string, data?: unknown) => { sent.push([channel, data]); } };
  return { value, sent, ctx: { state: { value }, bus } };
}

test('组件状态的收窄：连接之前、未收到合格的状态时为 null；收窄失败、值为 null(主进程部分重载)时 local 保留上一份，current 为 null', () => {
  const { value, ctx } = services({ n: 0 });
  const main = ownMain(read);
  const both = (): unknown[] => [main.local.value, main.current.value];
  assert.deepEqual(both(), [null, null]);
  value.value = 'broken';
  main.connect(ctx);
  assert.deepEqual(both(), [null, null]);
  value.value = { n: 1 };
  assert.deepEqual(both(), [{ n: 1 }, { n: 1 }]);
  value.value = null;
  assert.deepEqual(both(), [{ n: 1 }, null]);
  value.value = 'broken';
  assert.deepEqual(both(), [{ n: 1 }, null]);
  // 其间没有读取：到来时即记录
  value.value = { n: 5 };
  value.value = null;
  assert.deepEqual(main.local.value, { n: 5 });
  main.stop();
  value.value = { n: 6 };
  assert.deepEqual(main.local.value, { n: 5 });
});

test('连接时已发布的状态随即可读', () => {
  const main = ownMain(read);
  main.connect(services({ n: 3 }).ctx);
  assert.deepEqual(main.local.value, { n: 3 });
});

test('发给主进程部分的消息经总线发送；连接之前不发', () => {
  const { sent, ctx } = services();
  const main = ownMain(read);
  main.send('x.y/act', 1);
  main.connect(ctx);
  main.send('x.y/act', 2);
  main.send('x.y/open');
  assert.deepEqual(sent, [['x.y/act', 2], ['x.y/open', undefined]]);
});
