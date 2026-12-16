import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ImeClient } from '../components/ime/src/client.ts';

// 假的工作线程：key 返回 commit = 键名(名称为 slow 的延迟 30 毫秒)；raw 返回错误；importDict 返回 7 条；schema 不响应；clear 抛出未捕获的异常
const WORKER = `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', ({ id, req }) => {
  if (req.kind === 'clear') throw new Error('boom');
  if (req.kind === 'schema') return;
  if (req.kind === 'raw') return parentPort.postMessage({ id, error: 'bad request' });
  if (req.kind === 'importDict') return parentPort.postMessage({ id, ok: { count: 7 } });
  setTimeout(() => parentPort.postMessage({ id, ok: { commit: req.name, composition: '', compositionCaret: 0, candidates: [] } }), req.name === 'slow' ? 30 : 0);
});
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-worker-'));
const file = path.join(dir, 'worker.mjs');
fs.writeFileSync(file, WORKER);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function client(): { ime: ImeClient; logs: string[] } {
  const logs: string[] = [];
  return { ime: new ImeClient(file, '', text => { logs.push(text); }), logs };
}

test('调用端：请求依次执行，结果按顺序返回；线程返回的错误仅使对应请求失败', async () => {
  const { ime } = client();
  try {
    const done: string[] = [];
    const slow = ime.request({ kind: 'key', name: 'slow' }).then(r => done.push(r.commit ?? ''));
    const failed = ime.request({ kind: 'raw' });
    const fast = ime.request({ kind: 'key', name: 'fast' }).then(r => done.push(r.commit ?? ''));
    await assert.rejects(failed, /bad request/);
    await Promise.all([slow, fast]);
    assert.deepEqual(done, ['slow', 'fast']);
    assert.equal(await ime.importDict('clover', 'x.txt'), 7);
  } finally {
    ime.stop();
  }
});

test('调用端：线程出错退出后，等待中及后续的请求均失败', async () => {
  const { ime, logs } = client();
  try {
    const crashed = ime.request({ kind: 'clear' });
    const queued = ime.request({ kind: 'key', name: 'a' });
    await assert.rejects(crashed, /输入法线程出错：boom/);
    await assert.rejects(queued, /输入法线程出错：boom/);
    await assert.rejects(ime.request({ kind: 'key', name: 'b' }), /输入法线程出错：boom/);
    await assert.rejects(ime.importDict('clover', 'x.txt'), /输入法线程出错：boom/);
    assert.deepEqual(logs, ['ime worker error: boom']);
  } finally {
    ime.stop();
  }
});

test('调用端：停止线程时等待中的请求失败', async () => {
  const { ime } = client();
  const pending = ime.request({ kind: 'schema', id: 'clover', switches: {} });
  const queued = ime.request({ kind: 'key', name: 'a' });
  ime.stop();
  await assert.rejects(pending, /输入法线程已退出/);
  await assert.rejects(queued, /输入法线程已退出/);
});
