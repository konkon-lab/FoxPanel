// 几组模型文件的下载和删除(components/_shared/model-library.ts)：各组是否下载完整、进度、磁盘空间、取消、卸载后继续下载、删除。
// 下载用假的 fetch，文件写在临时目录；模型文件是几个字节的小文件。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PART } from '../components/_shared/download.ts';
import { faultOf, LowSpace, readFault } from '../components/_shared/fault.ts';
import { bytesOf, fileAt, hasBytes, Library, type ModelFile } from '../components/_shared/model-library.ts';
import { readLibrary, readModelsOp } from '../components/_shared/pack-state.ts';

const GB = 1024 ** 3;
const SOURCES = ['https://one.test/models', 'https://two.test/models'];
const CONTENT: Record<string, string> = { 'a.bin': 'aaaaaaaaaaaa', 'b.bin': 'bbbbbbbb', 'shared.bin': 'ssss' };
const fileOf = (name: string): ModelFile => {
  const text = CONTENT[name] ?? assert.fail(name);
  return { name, bytes: text.length, sha256: crypto.createHash('sha256').update(text).digest('hex'), urls: SOURCES.map(s => `${s}/${name}`) };
};
const A = fileOf('a.bin');
const B = fileOf('b.bin');
const SHARED = fileOf('shared.bin');
// 两组模型，共用一个文件
const PACKS = { first: [A, SHARED], second: [B, SHARED] };

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-model-library-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

const put = (dir: string, name: string, text = CONTENT[name] ?? ''): void => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};

// 一直有数据的回应；signal 中止时断开，和真的 fetch 一样
const streaming = (signal: AbortSignal | null | undefined, sent: () => void): Response => new Response(new ReadableStream<Uint8Array<ArrayBuffer>>({
  pull(c) {
    if (signal?.aborted) return c.error(signal.reason);
    c.enqueue(new Uint8Array(1));
    sent();
  },
}));

// 下载源给出文件表里的内容
const serve = (url: string): Response => new Response(CONTENT[path.posix.basename(new URL(url).pathname)] ?? assert.fail(url));

interface Over {
  free?: number;
  respond?: (url: string, signal: AbortSignal | null | undefined) => Response;
  stored?: Map<string, unknown>;
}

// 基于临时文件夹创建；free 为磁盘剩余字节数，fetch 记下请求过的地址、按 respond 回应(不给时 404)，stored 是组件数据
function libraryIn(dir: string, over: Over = {}) {
  const asked: string[] = [];
  const logs: string[] = [];
  const stored = over.stored ?? new Map<string, unknown>();
  let changes = 0;
  const library = new Library({
    dir, packs: PACKS,
    fetch: async (input, init) => {
      asked.push(String(input));
      return over.respond?.(String(input), init?.signal) ?? new Response(null, { status: 404 });
    },
    space: async () => over.free ?? 100 * GB,
    storage: {
      get: <T>(key: string) => Promise.resolve((stored.get(key) ?? null) as T | null),
      set: async (key, value) => { stored.set(key, value); },
      delete: async key => { stored.delete(key); },
    },
    log: text => { logs.push(text); },
    changed: () => { changes++; },
  });
  return { library, asked, logs, stored, changes: () => changes };
}

test('缺失或字节数不符的文件视为未下载；一组的进度计入部分下载的文件；已下载完整的不再下载', async t => {
  const dir = tempDir(t);
  const { library, asked } = libraryIn(dir);
  const total = bytesOf(PACKS.first);
  assert.deepEqual((['first', 'second'] as const).map(p => library.progress(p)), [
    { total, have: 0, ready: false, removable: false },
    { total: bytesOf(PACKS.second), have: 0, ready: false, removable: false },
  ]);
  put(dir, SHARED.name);
  put(dir, `${A.name}${PART}`, 'aaa');
  assert.deepEqual(library.progress('first'), { total, have: SHARED.bytes + 3, ready: false, removable: true });
  put(dir, A.name, 'aaaaaaaaaaa');
  assert.deepEqual([hasBytes(fileAt(dir, A), A.bytes), library.missing('first')], [false, [A]]);
  put(dir, A.name);
  assert.deepEqual([library.ready('first'), library.ready('second')], [true, false]);
  // 第二组在磁盘上的只有和第一组共用的那个文件，第一组下载完整时保留该文件：第二组没有可删除的文件
  assert.deepEqual(library.progress('second'), { total: bytesOf(PACKS.second), have: SHARED.bytes, ready: false, removable: false });
  assert.equal(await library.download('first'), false);
  assert.deepEqual(asked, []);
});

test('下载：后续文件的部分下载计入进度，下载过程中进度不回退', async t => {
  const dir = tempDir(t);
  put(dir, `${SHARED.name}${PART}`, 'ss');
  const seen: number[] = [];
  const l = libraryIn(dir, {
    respond: (url, signal) => {
      seen.push(l.library.progress('first').have);
      // 后一个文件从已保留的两个字节处继续下载
      if (url.endsWith(SHARED.name)) return new Response('ss', { status: 206, headers: { 'content-range': `bytes 2-3/${SHARED.bytes}` } });
      return signal?.aborted ? assert.fail() : serve(url);
    },
  });
  assert.equal(l.library.progress('first').have, 2);
  assert.equal(await l.library.download('first'), true);
  seen.push(l.library.progress('first').have);
  assert.deepEqual(seen, [2, A.bytes + 2, A.bytes + SHARED.bytes]);
});

test('下载：依次下载一组中缺失的文件，校验后移至目标位置；进度通知界面，下载完成后不保留记录', async t => {
  const dir = tempDir(t);
  const l = libraryIn(dir, { respond: serve });
  put(dir, SHARED.name);
  assert.equal(await l.library.download('first'), true);
  assert.deepEqual(l.asked, [`${SOURCES[0]}/${A.name}`]);
  assert.equal(fs.readFileSync(fileAt(dir, A), 'utf8'), CONTENT[A.name]);
  assert.deepEqual([l.library.downloading, l.library.error, l.stored.size, l.logs], [null, null, 0, ['downloaded a.bin from one.test']]);
  assert.ok(l.changes() >= 2);
});

test('磁盘空间不足时不开始下载；下载失败时保留原因，再次下载或删除时清除', async t => {
  const dir = tempDir(t);
  const full = libraryIn(dir, { free: 1 });
  await full.library.download('first');
  assert.ok(full.library.error instanceof LowSpace && full.library.error.kind === 'disk');
  assert.deepEqual([full.asked, full.library.downloading], [[], null]);
  const broken = libraryIn(dir);
  const running = broken.library.download('first');
  assert.equal(broken.library.downloading, 'first');
  // 已经在下时不再开始
  assert.equal(await broken.library.download('second'), false);
  await running;
  assert.equal(broken.library.downloading, null);
  assert.match(broken.library.error?.message ?? '', /^无法下载 .*http 404/);
  assert.deepEqual(broken.asked, SOURCES.map(s => `${s}/${A.name}`));
  assert.deepEqual([broken.logs.length, broken.stored.size], [1, 0]);
  await broken.library.remove('first');
  assert.equal(broken.library.error, null);
});

test('取消时停止，不视为失败，保留部分下载的文件，不记录续传', async t => {
  const dir = tempDir(t);
  const l = libraryIn(dir, { respond: (_url, signal) => streaming(signal, () => l.library.cancel()) });
  assert.equal(await l.library.download('first'), false);
  assert.deepEqual([l.library.downloading, l.library.error, l.logs, l.stored.size], [null, null, [], 0]);
  assert.ok(fs.existsSync(fileAt(dir, A) + PART));
  assert.equal(await l.library.resume(), false);
});

test('组件卸载：下载结束处理完成后 close 才返回，已记录的模型组在下次加载时继续下载；文件夹换了、要下的文件换了、已经下齐时不接着下，记录删掉', async t => {
  const dir = tempDir(t);
  let closing: Promise<void> | undefined;
  const first = libraryIn(dir, { respond: (_url, signal) => streaming(signal, () => { closing ??= first.library.close(); }) });
  const running = first.library.download('first');
  await running;
  assert.equal(first.library.downloading, null);
  await closing;
  const record = { dir, pack: 'first', files: [A.name, SHARED.name] };
  assert.deepEqual([first.library.error, first.stored.get('downloading')], [null, record]);
  // 卸载之后不再开始
  assert.equal(await first.library.download('second'), false);

  const next = libraryIn(dir, { stored: first.stored, respond: serve });
  assert.equal(await next.library.resume(), true);
  assert.deepEqual([next.library.ready('first'), next.stored.size], [true, 0]);

  // 记录存在且该组已下载完整：不下载并删除记录；此后删除该组也不会自动重新下载
  const done = libraryIn(dir, { stored: new Map([['downloading', record]]) });
  assert.equal(await done.library.resume(), false);
  assert.deepEqual([done.asked, done.stored.size], [[], 0]);
  await done.library.remove('first');
  assert.equal(await done.library.resume(), false);
  assert.deepEqual(done.asked, []);

  const moved = libraryIn(tempDir(t), { stored: new Map([['downloading', record]]) });
  assert.equal(await moved.library.resume(), false);
  assert.deepEqual([moved.asked, moved.stored.size], [[], 0]);
  const other = libraryIn(dir, { stored: new Map([['downloading', { ...record, files: ['old.bin', SHARED.name] }]]) });
  assert.equal(await other.library.resume(), false);
  assert.deepEqual([other.asked, other.stored.size], [[], 0]);
  for (const bad of [null, 3, { dir, pack: 'first' }, { dir, pack: 'nope', files: [A.name] }]) {
    const odd = libraryIn(dir, { stored: new Map([['downloading', bad]]) });
    assert.equal(await odd.library.resume(), false);
    assert.deepEqual(odd.asked, []);
  }
});

test('删除一组时保留另一组的文件，另一组正在下载时亦然；正在下载的组不删除；部分下载的文件可删除', async t => {
  const dir = tempDir(t);
  const { library } = libraryIn(dir);
  for (const f of [SHARED, B, A]) put(dir, f.name);
  await library.remove('first');
  assert.deepEqual(fs.readdirSync(dir).sort(), [B.name, SHARED.name].sort());
  await library.remove('second');
  assert.deepEqual(fs.readdirSync(dir), []);
  put(dir, `${A.name}${PART}`, 'aa');
  assert.equal(library.progress('first').removable, true);
  await library.remove('first');
  assert.deepEqual(fs.readdirSync(dir), []);

  for (const f of [SHARED, B]) put(dir, f.name);
  let started = (): void => undefined;
  const reached = new Promise<void>(resolve => { started = resolve; });
  const busy = libraryIn(dir, { respond: (_url, signal) => streaming(signal, started) });
  const running = busy.library.download('first');
  await reached;
  assert.equal(busy.library.progress('first').removable, false);
  await busy.library.remove('first');
  await busy.library.remove('second');
  busy.library.cancel();
  await running;
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${A.name}${PART}`, SHARED.name].sort());
});

test('状态：各组按次序给出进度，附正在下载的组和失败的原因；状态栏项显示正在下载的组的百分比，没有下载时为空', async t => {
  const dir = tempDir(t);
  put(dir, B.name);
  put(dir, SHARED.name);
  put(dir, `${A.name}${PART}`, 'aaa');
  const l = libraryIn(dir, { free: 1 });
  const first = { pack: 'first', total: 16, have: 7, ready: false, removable: true };
  const second = { pack: 'second', total: 12, have: 12, ready: true, removable: true };
  assert.deepEqual([l.library.state(), l.library.status('甲')], [{ packs: [first, second], downloading: null, downloadFault: null }, null]);
  const running = l.library.download('first');
  // 正在下载的组不可删除；7 / 16 字节向下取整
  assert.deepEqual(l.library.state(), { packs: [{ ...first, removable: false }, second], downloading: 'first', downloadFault: null });
  assert.deepEqual(l.library.status('甲'), { led: 'wait', label: '甲', value: '43%' });
  await running;
  assert.deepEqual([l.library.state().downloading, l.library.state().downloadFault?.kind, l.library.status('甲')], [null, 'disk', null]);
});

test('状态和操作的收窄：合格的原样使用，组名、字节数、原因有一项不对时整份不采用', () => {
  const isPack = (v: unknown): v is 'first' | 'second' => v === 'first' || v === 'second';
  const pack = { pack: 'first', total: 16, have: 7, ready: false, removable: true };
  const state = { packs: [pack, { ...pack, pack: 'second' }], downloading: 'first', downloadFault: { kind: 'other', text: 'x' } };
  assert.deepEqual(readLibrary(state, isPack), state);
  const idle = { packs: [], downloading: null, downloadFault: null };
  assert.deepEqual(readLibrary(idle, isPack), idle);
  const packs = [{ ...pack, pack: 'third' }, { ...pack, have: -1 }, { ...pack, total: 1.5 }, { ...pack, ready: 1 }, { ...pack, removable: undefined }, null];
  for (const bad of [null, {}, ...packs.map(p => ({ ...state, packs: [pack, p] })), { ...state, downloading: 'third' }, { ...state, downloadFault: { kind: 'memory', free: 1, need: 2 } }]) {
    assert.equal(readLibrary(bad, isPack), null, JSON.stringify(bad));
  }

  for (const op of [{ action: 'cancel' }, { action: 'download', pack: 'first' }, { action: 'remove', pack: 'second' }]) assert.deepEqual(readModelsOp(op, isPack), op);
  for (const bad of [null, {}, { action: 'download' }, { action: 'remove', pack: 'third' }, { action: 'format', pack: 'first' }]) assert.equal(readModelsOp(bad, isPack), null);
});

test('失败的原因：磁盘、显存空间不足时包含剩余和所需字节数，其他情况为错误文字；没有失败时为 null，收到的格式不对或不是该类空间时为 undefined', () => {
  for (const [kind, other] of [['disk', 'memory'], ['memory', 'disk']] as const) {
    const low = { kind, free: 3, need: 4 };
    const text = { kind: 'other', text: 'x' };
    const errors = [new LowSpace(kind, 3, 4, 'low'), new Error('x'), new LowSpace(other, 3, 4, 'x')];
    assert.deepEqual(errors.map(e => faultOf(kind, e)), [low, text, text]);
    assert.deepEqual([low, text, null].map(v => readFault(kind, v)), [low, text, null]);
    const bad = [{ ...low, kind: other }, { kind, free: '3' }, { kind: 'other' }, {}, undefined, 'x'];
    assert.deepEqual(bad.map(v => readFault(kind, v)), bad.map(() => undefined));
  }
});
