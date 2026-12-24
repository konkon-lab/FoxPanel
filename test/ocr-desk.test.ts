// 识别文字的调度(components/screen-translate/src/ocr-desk.ts)：工作线程的启动和替换、识别的时限、闲置后释放模型、
// 模型文件的操作和识别的次序、停用。线程的连接是假的，由测试回消息。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import type { Link } from '../components/screen-translate/src/ocr-client.ts';
import { Desk, IDLE_MS, READ_MS } from '../components/screen-translate/src/ocr-desk.ts';
import type { FromWorker, ToWorker } from '../components/screen-translate/src/ocr-protocol.ts';
import { settle } from './screen-translate-helpers.ts';

const never = new AbortController().signal;
const LATE = `recognition did not finish in ${READ_MS} ms`;
const bitmap = (): Bitmap => ({ width: 1, height: 1, rgba: new Uint8Array(4) });
const outcome = (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: unknown) => `failed ${e instanceof Error ? e.message : String(e)}`);

// 一个假的工作线程
interface Thread {
  posts: ToWorker[];
  kinds(): string[];
  say(m: FromWorker): void;
  down(error: string | null): void;
  done(): void;                       // 完成最近一次识别，识别出 0 行
}

function rig(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = {
    threads: [] as Thread[],
    logs: [] as string[],
    changes: 0,
    missing: null as string | null,   // 不是 null 时检查以此失败
    desk: null as unknown as Desk,
    get last() { return r.threads.at(-1) ?? assert.fail('没有启动线程'); },
    wait: (ms: number): void => t.mock.timers.tick(ms),
  };
  const start = (): Link => {
    let message: (m: FromWorker) => void = () => undefined;
    let down: (error: string | null) => void = () => undefined;
    const thread: Thread = {
      posts: [],
      kinds: () => thread.posts.map(m => m.kind),
      say: m => message(m),
      down: error => down(error),
      done: () => {
        const read = thread.posts.findLast(m => m.kind === 'read') ?? assert.fail('没有进行中的识别');
        message({ kind: 'lines', job: read.job, lines: [], bitmap: read.bitmap, detMs: 1, recMs: 2 });
      },
    };
    r.threads.push(thread);
    return {
      post: m => { thread.posts.push(m); },
      onMessage: fn => { message = fn; },
      onDown: fn => { down = fn; },
      close: () => Promise.resolve(),
    };
  };
  r.desk = new Desk({
    check: () => { if (r.missing !== null) throw new Error(r.missing); },
    start,
    log: (text, level = 'info') => { r.logs.push(`${level}: ${text}`); },
    changed: () => { r.changes++; },
  });
  return r;
}

test('线程在首次识别时启动，之后的识别使用同一个线程；检查未通过时识别以其原因失败，不启动线程', async t => {
  const r = rig(t);
  r.missing = 'the standard models are not downloaded';
  assert.equal(await outcome(r.desk.read(bitmap(), never)), `failed ${r.missing}`);
  assert.deepEqual([r.threads.length, r.desk.fault], [0, null]);
  r.missing = null;
  for (let i = 0; i < 2; i++) {
    const read = outcome(r.desk.read(bitmap(), never));
    await settle();
    r.last.done();
    assert.equal(await read, 'ok');
  }
  assert.deepEqual([r.threads.length, r.last.kinds()], [1, ['read', 'read']]);
});

test('时限：到时识别失败，线程由新线程替换；已返回结果或已中止的不再计时', async t => {
  const r = rig(t);
  const quick = outcome(r.desk.read(bitmap(), never));
  await settle();
  r.last.say({ kind: 'ready', version: '1' });
  r.last.done();
  assert.equal(await quick, 'ok');
  const stop = new AbortController();
  const dropped = outcome(r.desk.read(bitmap(), stop.signal));
  await settle();
  stop.abort(new Error('capture replaced'));
  assert.equal(await dropped, 'failed capture replaced');
  await settle();
  r.wait(READ_MS);
  await settle();
  assert.deepEqual([r.threads.length, r.last.kinds()], [1, ['read', 'read', 'cancel']]);

  const slow = outcome(r.desk.read(bitmap(), never));
  await settle();
  r.wait(READ_MS - 1);
  assert.equal(r.last.kinds().at(-1), 'read');
  r.wait(1);
  assert.equal(await slow, `failed ${LATE}`);
  assert.deepEqual([READ_MS, r.last.kinds().slice(-2), r.desk.fault], [30_000, ['cancel', 'close'], null]);
  assert.ok(r.logs.includes(`warn: the recognition thread is replaced: ${LATE}`));
  const next = outcome(r.desk.read(bitmap(), never));
  await settle();
  r.last.done();
  assert.deepEqual([await next, r.threads.length], ['ok', 2]);
});

test('替换：加载完成之后出错的线程在下一次识别时替换，此前 fault 为其原因；运行库无法加载的线程不替换，之后的识别以同一原因失败', async t => {
  const r = rig(t);
  const running = outcome(r.desk.read(bitmap(), never));
  await settle();
  r.last.say({ kind: 'ready', version: '1' });
  r.last.down('out of memory');
  const reason = 'recognition thread stopped: out of memory';
  assert.equal(await running, `failed ${reason}`);
  assert.deepEqual([r.desk.fault, r.changes, r.threads.length], [reason, 1, 1]);

  const second = outcome(r.desk.read(bitmap(), never));
  await settle();
  assert.deepEqual([r.desk.fault, r.changes, r.threads.length], [null, 2, 2]);
  r.last.say({ kind: 'broken', error: 'bad dll' });
  const broken = 'failed cannot load onnxruntime: bad dll';
  assert.equal(await second, broken);
  assert.equal(await outcome(r.desk.read(bitmap(), never)), broken);
  assert.deepEqual([r.threads.length, r.logs.filter(l => l.includes('is replaced')).length], [2, 1]);
});

test('闲置：最近一次识别结束 5 分钟后令线程释放模型，仅一次；期间有新的识别时重新计时', async t => {
  const r = rig(t);
  const read = async (): Promise<void> => {
    const done = r.desk.read(bitmap(), never);
    await settle();
    r.last.done();
    await done;
  };
  await read();
  r.wait(IDLE_MS - 1);
  await settle();
  await read();
  r.wait(IDLE_MS - 1);
  await settle();
  assert.deepEqual([IDLE_MS, r.last.kinds()], [300_000, ['read', 'read']]);
  r.wait(1);
  await settle();
  r.last.say({ kind: 'unloaded' });
  await settle();
  r.wait(IDLE_MS);
  await settle();
  assert.deepEqual(r.last.kinds(), ['read', 'read', 'unload']);
});

test('模型文件的操作：线程释放模型后执行；完成之前提交的识别等待其完成，不抢先加载模型；操作失败不影响之后的识别', async t => {
  const r = rig(t);
  const first = r.desk.read(bitmap(), never);
  await settle();
  r.last.done();
  await first;
  const steps: string[] = [];
  let finish = (): void => assert.fail('没有执行');
  const removing = r.desk.vacate(() => {
    steps.push('remove');
    return new Promise<void>(resolve => { finish = resolve; });
  });
  const reading = outcome(r.desk.read(bitmap(), never));
  await settle();
  assert.deepEqual([r.last.kinds(), steps], [['read', 'unload'], []]);
  r.last.say({ kind: 'unloaded' });
  await settle();
  assert.deepEqual([r.last.kinds(), steps], [['read', 'unload'], ['remove']]);
  r.missing = 'the standard models are not downloaded';
  finish();
  await removing;
  assert.equal(await reading, `failed ${r.missing}`);

  r.missing = null;
  const failing = outcome(r.desk.vacate(() => Promise.reject(new Error('EBUSY'))));
  const after = outcome(r.desk.read(bitmap(), never));
  await settle();
  r.last.say({ kind: 'unloaded' });
  assert.equal(await failing, 'failed EBUSY');
  await settle();
  r.last.done();
  assert.equal(await after, 'ok');
});

test('线程无响应时：等待释放模型的操作在识别超时、线程被替换后继续', async t => {
  const r = rig(t);
  const first = r.desk.read(bitmap(), never);
  await settle();
  r.last.done();
  await first;
  let removed = false;
  const removing = r.desk.vacate(() => {
    removed = true;
    return Promise.resolve();
  });
  const reading = outcome(r.desk.read(bitmap(), never));
  await settle();
  assert.equal(removed, false);
  r.wait(READ_MS);
  await removing;
  assert.deepEqual([removed, await reading, r.last.kinds()], [true, `failed ${LATE}`, ['read', 'unload', 'close']]);
});

test('停用：进行中和排队中的识别失败，之后的识别不启动线程；进行中的文件操作完成、当前和已替换的线程均退出后完成', async t => {
  const r = rig(t);
  const slow = outcome(r.desk.read(bitmap(), never));
  await settle();
  r.wait(READ_MS);
  assert.equal(await slow, `failed ${LATE}`);
  const running = outcome(r.desk.read(bitmap(), never));
  await settle();
  let finish = (): void => assert.fail('没有执行');
  const removing = r.desk.vacate(() => new Promise<void>(resolve => { finish = resolve; }));
  const queued = outcome(r.desk.read(bitmap(), never));
  let closed = false;
  const closing = r.desk.close().then(() => { closed = true; });
  assert.deepEqual(await Promise.all([running, queued]), Array<string>(2).fill('failed the component is closing'));
  assert.equal(await outcome(r.desk.read(bitmap(), never)), 'failed the component is closing');
  await settle();
  assert.deepEqual([r.threads.map(x => x.kinds()), closed], [[['read', 'cancel', 'close'], ['read', 'cancel', 'close']], false]);
  for (const step of [() => r.threads[0]?.down(null), () => r.threads[1]?.down(null), () => finish()]) {
    assert.equal(closed, false);
    step();
    await settle();
  }
  await Promise.all([closing, removing]);
  // 停用之后不再计时
  r.wait(IDLE_MS);
  await settle();
  assert.equal(r.threads.length, 2);
});
