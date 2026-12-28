import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLOSE_MS, ImeClient, type Link } from '../components/ime/src/client.ts';
import type { ImeMessage, ImeResult, ToWorker } from '../components/ime/src/protocol.ts';
import { workerLink } from '../components/_shared/worker-link.ts';

// 假的工作线程：key 返回 commit = 键名(名称为 slow 的延迟 30 毫秒)；raw 返回错误；importDict 返回 7 条，deploy 没有返回值；clear 抛出未捕获的异常；
// 收到 close 后断开连接，线程随后自行退出
const WORKER = `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', m => {
  if (m.kind === 'close') return parentPort.close();
  const { id, req } = m;
  if (req.kind === 'clear') throw new Error('boom');
  if (req.kind === 'raw') return parentPort.postMessage({ id, error: 'bad request' });
  if (req.kind === 'importDict') return parentPort.postMessage({ id, reply: 7 });
  if (req.kind === 'deploy') return parentPort.postMessage({ id, reply: undefined });
  setTimeout(() => parentPort.postMessage({ id, reply: { commit: req.name, composition: '', compositionCaret: 0, candidates: [] } }), req.name === 'slow' ? 30 : 0);
});
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-worker-'));
const file = path.join(dir, 'worker.mjs');
fs.writeFileSync(file, WORKER);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function client(): { ime: ImeClient; logs: string[] } {
  const logs: string[] = [];
  return { ime: new ImeClient(workerLink(file, { koffi: '' }), text => { logs.push(text); }), logs };
}

interface Rig {
  ime: ImeClient;
  sent: ToWorker[];                   // 发给线程的消息
  logs: string[];
  closed(): number;                   // 终止线程的次数
  reply(m: ImeMessage): void;         // 线程回一条消息
  down(error: string | null): void;   // 线程出错或退出
}

// 连接是假的调用端：线程的回复、出错和退出由测试触发
function rig(): Rig {
  const sent: ToWorker[] = [];
  const logs: string[] = [];
  let closed = 0;
  let reply = (_m: ImeMessage): void => assert.fail('没有订阅 onMessage');
  let down = (_error: string | null): void => assert.fail('没有订阅 onDown');
  const link: Link = {
    post: m => void sent.push(m),
    onMessage: fn => { reply = fn; },
    onDown: fn => { down = fn; },
    close: () => {
      closed++;
      return Promise.resolve();
    },
  };
  const ime = new ImeClient(link, (text, level = 'info') => void logs.push(`${level} ${text}`));
  return { ime, sent, logs, closed: () => closed, reply: m => reply(m), down: error => down(error) };
}

const turn = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });
const typed = (commit: string): ImeResult => ({ commit, composition: '', compositionCaret: 0, candidates: [], next: null, spellings: [], spelling: null, compositionFixed: 0 });

test('调用端：请求依次执行，结果按顺序返回；线程返回的错误仅使对应请求失败；停止时线程自行退出，之后的请求失败', async () => {
  const { ime, logs } = client();
  const done: string[] = [];
  const slow = ime.request({ kind: 'key', name: 'slow' }).then(r => done.push(r.commit ?? ''));
  const failed = ime.request({ kind: 'raw' });
  const fast = ime.request({ kind: 'key', name: 'fast' }).then(r => done.push(r.commit ?? ''));
  await assert.rejects(failed, /bad request/);
  await Promise.all([slow, fast]);
  assert.deepEqual(done, ['slow', 'fast']);
  assert.deepEqual([await ime.request({ kind: 'importDict', dict: 'clover', file: 'x.txt' }), await ime.request({ kind: 'deploy' })], [7, undefined]);
  await ime.stop();
  await assert.rejects(ime.request({ kind: 'key', name: 'a' }), /输入法线程已退出/);
  assert.deepEqual(logs, []);
});

test('调用端：线程出错退出后，等待中及后续的请求均失败', async () => {
  const { ime, logs } = client();
  const crashed = ime.request({ kind: 'clear' });
  const queued = ime.request({ kind: 'key', name: 'a' });
  await assert.rejects(crashed, /输入法线程出错：boom/);
  await assert.rejects(queued, /输入法线程出错：boom/);
  await assert.rejects(ime.request({ kind: 'key', name: 'b' }), /输入法线程出错：boom/);
  await assert.rejects(ime.request({ kind: 'importDict', dict: 'clover', file: 'x.txt' }), /输入法线程出错：boom/);
  await ime.stop();
  assert.deepEqual(logs, ['ime worker error: boom']);
});

test('调用端：停止时正在执行的请求仍取得结果，排队中的失败、不发给线程；线程退出后停止才完成，不终止线程', async () => {
  const r = rig();
  const running = r.ime.request({ kind: 'key', name: 'a' });
  const queued = r.ime.request({ kind: 'key', name: 'b' });
  const rejected = assert.rejects(queued, /输入法线程已退出/);
  await turn();
  let done = false;
  const stopping = r.ime.stop();
  void stopping.then(() => { done = true; });
  assert.deepEqual(r.sent, [{ kind: 'request', id: 1, req: { kind: 'key', name: 'a' } }, { kind: 'close' }]);
  r.reply({ id: 1, reply: typed('A') });
  assert.equal((await running).commit, 'A');
  await rejected;
  await turn();
  assert.equal(done, false);
  r.down(null);
  await stopping;
  assert.deepEqual([r.sent.length, r.closed(), r.logs], [2, 0, []]);
});

test('调用端：停止期间线程退出或出错时，仍在执行的请求失败；出错只由停止过程记一条警告', async () => {
  const r = rig();
  const running = assert.rejects(r.ime.request({ kind: 'deploy' }), /输入法线程已退出/);
  await turn();
  const stopping = r.ime.stop();
  r.down('boom');
  r.down(null);
  await Promise.all([running, stopping]);
  assert.deepEqual([r.closed(), r.logs], [0, ['warn the ime thread failed while closing: boom']]);
});

test('调用端：线程已出错或退出时停止，不发送关闭请求', async () => {
  const r = rig();
  r.down('boom');
  r.down(null);
  await r.ime.stop();
  assert.deepEqual([r.sent, r.closed(), r.logs], [[], 1, ['error ime worker error: boom']]);
});

test('调用端：线程意外终止时通知一次并记一条错误，通知时请求已不可用；主动停止后的退出不通知', async () => {
  const crashed = rig();
  let told = 0;
  crashed.ime.onDown(() => { told++; });
  crashed.down('boom');
  crashed.down(null);
  assert.deepEqual([told, crashed.logs], [1, ['error ime worker error: boom']]);
  await assert.rejects(crashed.ime.request({ kind: 'deploy' }), /输入法线程出错：boom/);

  const left = rig();
  left.ime.onDown(() => { told++; });
  left.down(null);
  assert.deepEqual([told, left.logs], [2, ['error ime worker exited unexpectedly']]);

  const stopped = rig();
  stopped.ime.onDown(() => { told++; });
  const stopping = stopped.ime.stop();
  stopped.down(null);
  await stopping;
  assert.deepEqual([told, stopped.logs], [2, []]);
});

test('调用端：线程超过时限未退出时记警告并终止', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  const stopping = r.ime.stop();
  t.mock.timers.tick(CLOSE_MS);
  await stopping;
  assert.deepEqual([r.sent, r.closed(), r.logs], [[{ kind: 'close' }], 1, [`warn the ime thread did not exit in ${CLOSE_MS} ms, terminating it`]]);
});
