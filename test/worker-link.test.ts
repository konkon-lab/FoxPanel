// 组件工作线程的停止过程(components/_shared/worker-link.ts 的 workerStop)：连接是假的，线程出错和退出由测试触发；
// 和组件创建工作线程的位置。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { type WorkerLink, workerStop } from '../components/_shared/worker-link.ts';

interface Rig {
  life: ReturnType<typeof workerStop>;
  sent: unknown[];                    // 发给线程的消息，附带发送时的 stopped
  logs: string[];
  downs: (string | null)[];           // 转告的出错和退出
  closed(): number;                   // 终止线程的次数
  down(error: string | null): void;   // 线程出错或退出
}

function rig(ms = 60_000): Rig {
  const sent: unknown[] = [];
  const logs: string[] = [];
  const downs: (string | null)[] = [];
  let closed = 0;
  let down = (_error: string | null): void => assert.fail('没有订阅 onDown');
  const link: WorkerLink<string, never> = {
    post: m => void sent.push([m, life.stopped]),
    onMessage: () => undefined,
    onDown: fn => { down = fn; },
    close: () => {
      closed++;
      return Promise.resolve();
    },
  };
  const life = workerStop(link, {
    close: 'close', ms, name: 'test',
    log: (text, level = 'info') => void logs.push(`${level} ${text}`),
    down: error => void downs.push(error),
  });
  return { life, sent, logs, downs, closed: () => closed, down: error => down(error) };
}

const turn = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });

test('停止：只发送一次关闭请求，此时 stopped 已为真；线程退出后完成，不终止线程；重复调用返回同一个 promise', async () => {
  const r = rig();
  assert.equal(r.life.stopped, false);
  let done = false;
  const first = r.life.stop();
  void first.then(() => { done = true; });
  assert.equal(r.life.stop(), first);
  await turn();
  assert.deepEqual([r.sent, done], [[['close', true]], false]);
  r.down(null);
  assert.equal(r.life.stop(), first);
  await first;
  assert.deepEqual([r.closed(), r.logs, r.downs], [0, [], [null]]);
});

test('超过时限仍未退出：记警告并终止线程', async () => {
  const r = rig(20);
  await r.life.stop();
  assert.deepEqual([r.closed(), r.logs], [1, ['warn the test thread did not exit in 20 ms, terminating it']]);
});

test('关闭期间线程出错：记警告，不终止线程；出错和退出均转告', async () => {
  const r = rig();
  const ending = r.life.stop();
  r.down('boom');
  r.down(null);
  await ending;
  assert.deepEqual([r.closed(), r.logs, r.downs], [0, ['warn the test thread failed while closing: boom'], ['boom', null]]);
});

test('停止之前线程已出错或退出：各转告一次；停止时不发送关闭请求，直接终止线程，不记日志', async () => {
  for (const error of ['boom', null]) {
    const r = rig();
    r.down(error);
    assert.deepEqual([r.life.stopped, r.downs], [false, [error]]);
    await r.life.stop();
    assert.deepEqual([r.life.stopped, r.sent, r.closed(), r.logs], [true, [], 1, []]);
  }
});

test('组件的工作线程只经 components/_shared/worker-link.ts 创建', () => {
  const root = path.resolve(import.meta.dirname, '..', 'components');
  const files = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).map(f => f.replaceAll('\\', '/')).filter(f => /\.(ts|vue)$/.test(f));
  assert.deepEqual(files.filter(f => /\bnew Worker\(/.test(fs.readFileSync(path.join(root, f), 'utf8'))), ['_shared/worker-link.ts']);
});
