// 本地的识别服务的主进程部分(components/asr-local/src/main.ts)：模型的下载、续传和删除与工作线程的启动、停止，以及发给主窗口的状态和收到的操作。
// 下载源和工作线程都用假的；模型文件是几个字节的小文件，写在临时目录。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileAt, type ModelFile } from '../components/_shared/model-library.ts';
import { MODELS } from '../components/asr-local/src/channels.ts';
import type { Link } from '../components/asr-local/src/client.ts';
import { localRecognizer } from '../components/asr-local/src/main.ts';
import { MODELS_FOLDER, type Tier } from '../components/asr-local/src/models.ts';
import type { FromWorker, Setup, ToWorker } from '../components/asr-local/src/protocol.ts';
import { readState, type LocalState } from '../components/asr-local/src/state.ts';
import { configOf } from './component-config.ts';
import { mountRecognizer } from './recognizer-helpers.ts';
import { until } from './wait.ts';

const RUNTIME = 'file:///app/sherpa.js';
const NAME = { 'zh-Hans': '组件名', en: 'Component' };   // 应用信息里本组件的名字
const contentOf = (name: string): string => `content of ${name}`;
const fileOf = (name: string): ModelFile => ({
  name, bytes: contentOf(name).length, sha256: crypto.createHash('sha256').update(contentOf(name)).digest('hex'), urls: [`https://models.test/${name}`],
});
// 三档共用流式模型，后两档共用断句模型
const STREAM = fileOf('streaming/model');
const WHOLE = fileOf('whole/model');
const LARGE = fileOf('large/model');
const VAD = fileOf('vad/model');
const PACKS: Record<Tier, ModelFile[]> = { instant: [STREAM], accurate: [STREAM, WHOLE, VAD], best: [STREAM, LARGE, VAD] };

// 假的工作线程：收到关闭请求即退出，hold 为真时等到 exit() 才退出
function fakeWorker(setup: Setup, hold: boolean) {
  let onMessage: (m: FromWorker) => void = () => undefined;
  let onDown: (error: string | null) => void = () => undefined;
  const w = {
    setup,
    sent: [] as ToWorker[],
    exited: false,
    reply: (m: FromWorker): void => onMessage(m),
    exit: (): void => { w.exited = true; onDown(null); },
    link: {
      post: m => {
        w.sent.push(m);
        if (m.kind === 'close' && !hold) w.exit();
      },
      onMessage: fn => { onMessage = fn; },
      onDown: fn => { onDown = fn; },
      close: async () => { w.exited = true; },
    } satisfies Link,
  };
  return w;
}

interface Options {
  config?: Record<string, unknown>;   // 组件的设置里与清单的默认值不同的项
  dataDir?: string;
  stored?: Map<string, unknown>;
  hold?: boolean;            // 工作线程收到关闭请求后不立即退出
  fetch?: typeof fetch;
}

async function mount(t: TestContext, o: Options = {}) {
  const dataDir = o.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'asr-local-'));
  t.after(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });
  const dir = path.join(dataDir, ...MODELS_FOLDER);
  const stored = o.stored ?? new Map<string, unknown>();
  const on = new Map<string, (v: unknown) => void>();
  const workers: ReturnType<typeof fakeWorker>[] = [];
  const shown: LocalState[] = [];
  const asked: string[] = [];
  let status: unknown = null;
  const m = await mountRecognizer(t, localRecognizer({
    packs: PACKS,
    space: () => Promise.resolve(1024 ** 4),
    runtime: () => RUNTIME,
    open: setup => {
      const w = fakeWorker(setup, o.hold ?? false);
      workers.push(w);
      return w.link;
    },
    fetch: (input, init) => {
      asked.push(String(input));
      return o.fetch ? o.fetch(input, init) : Promise.resolve(new Response(contentOf(new URL(String(input)).pathname.slice(1))));
    },
  }), configOf('components/asr-local', o.config), {}, {
    dataDir,
    app: { info: { components: [{ id: 'yanuo.test', name: NAME, active: true, manifest: { requires: {} } }] } },
    storage: {
      get: key => Promise.resolve(stored.get(key) ?? null),
      set: (key, value) => { stored.set(key, value); return Promise.resolve(); },
      delete: key => { stored.delete(key); return Promise.resolve(); },
    },
    bus: {
      on: (channel, fn) => { on.set(channel, fn); return () => { on.delete(channel); }; },
      send: channel => assert.fail(`总线上不发 ${channel}`),
    },
    state: { set: v => { shown.push(readState(structuredClone(v)) ?? assert.fail('状态的格式不对')); } },
    status: { set: item => { status = item; } },
  });
  return {
    m, dir, stored, workers, shown, asked,
    status: (): unknown => status,
    act: (v: unknown): void => { on.get(MODELS)?.(v); },
    has: (file: ModelFile): boolean => fs.existsSync(fileAt(dir, file)),
    ready: (): Tier[] => (shown.at(-1)?.library.packs ?? []).filter(p => p.ready).map(p => p.pack),
  };
}

// 在数据文件夹里放好这些模型文件
function dataWith(files: readonly ModelFile[]): string {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-local-'));
  for (const file of files) {
    const at = fileAt(path.join(dataDir, ...MODELS_FOLDER), file);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, contentOf(file.name));
  }
  return dataDir;
}

test('模型齐全时加载组件即启动工作线程(交给它数据文件夹中的模型文件夹、原生库的地址、档位、线程数)，识别结果按约定发布；卸载时等待线程退出', async t => {
  const c = await mount(t, { config: { tier: 'accurate', threads: 3 }, dataDir: dataWith(PACKS.accurate), hold: true });
  const [w] = c.workers;
  assert.ok(w);
  assert.deepEqual(w.setup, { runtime: RUNTIME, dir: c.dir, tier: 'accurate', threads: 3 });
  assert.equal(c.m.states.at(-1)?.audio, true);
  c.m.begin(7);
  c.m.audio(7);
  c.m.end(7);
  assert.deepEqual(w.sent.map(s => s.kind), ['begin', 'audio', 'end']);
  w.reply({ kind: 'text', run: 1, text: '你好', final: false });
  w.reply({ kind: 'text', run: 1, text: '你好。', final: true });
  assert.deepEqual(c.m.results(), [[1, 7, '你好', false], [2, 7, '你好。', true]]);
  // 线程处理完这一次之后才写 done
  assert.equal(c.m.states.at(-1)?.done, 0);
  w.reply({ kind: 'done', run: 1 });
  await until(() => c.m.states.at(-1)?.done === 7, '写入 done');
  // 结束后尚未处理完的一次：卸载时不再向已关闭的线程发取消
  c.m.begin(8);
  c.m.end(8);
  let gone = false;
  const leaving = c.m.unload().then(() => { gone = true; });
  await new Promise(resolve => { setTimeout(resolve, 10); });
  assert.deepEqual([w.sent.at(-1), gone], [{ kind: 'close' }, false]);
  w.exit();
  await leaving;
  assert.deepEqual(c.asked, []);
});

test('未下载所选档位时不启动线程、不自动下载，每次识别按失败返回并记录原因；下载完成后随即启动线程，可以识别', async t => {
  const c = await mount(t);
  c.m.begin(3);
  assert.deepEqual([c.m.failed(), c.workers.length, c.asked.length], [3, 0, 0]);
  assert.deepEqual(c.m.logs, ['warn cannot recognize: the models of the instant mode are not downloaded']);
  assert.deepEqual([c.shown.at(-1)?.tier, c.ready(), c.status()], ['instant', [], null]);
  c.act({ action: 'download', pack: 'instant' });
  assert.equal(c.shown.at(-1)?.library.downloading, 'instant');
  assert.deepEqual(c.status(), { led: 'wait', label: NAME, value: '0%' });
  await until(() => c.workers.length === 1, '线程启动');
  assert.deepEqual([c.ready(), c.shown.at(-1)?.library.downloading, c.status()], [['instant'], null, null]);
  c.m.begin(4);
  assert.deepEqual(c.workers[0]?.sent, [{ kind: 'begin', run: 1 }]);
  await c.m.unload();
});

test('下载别的档位：不含所选档位的全部文件时不启动线程，包含时启动；共用的文件不重复下载', async t => {
  const c = await mount(t, { config: { tier: 'best' } });
  c.act({ action: 'download', pack: 'accurate' });
  await until(() => c.ready().includes('accurate'), '高精度下载完成');
  assert.deepEqual([c.ready(), c.workers.length], [['instant', 'accurate'], 0]);
  c.act({ action: 'download', pack: 'best' });
  await until(() => c.workers.length === 1, '线程启动');
  assert.deepEqual(c.asked.map(url => new URL(url).pathname), ['/streaming/model', '/whole/model', '/vad/model', '/large/model']);
  await c.m.unload();

  const d = await mount(t, { config: { tier: 'instant' } });
  d.act({ action: 'download', pack: 'best' });
  await until(() => d.workers.length === 1, '线程启动');
  assert.equal(d.workers[0]?.setup.tier, 'instant');
  await d.m.unload();
});

test('删除所选档位：进行中的识别按失败返回，线程退出后才删除文件，别的档位所需的文件保留；再次下载后重新启动线程', async t => {
  const c = await mount(t, { config: { tier: 'best' }, dataDir: dataWith([STREAM, WHOLE, LARGE, VAD]), hold: true });
  const [w] = c.workers;
  assert.ok(w);
  c.m.begin(5);
  c.act({ action: 'remove', pack: 'best' });
  c.act({ action: 'remove', pack: 'best' });   // 重复的请求排在后面
  await until(() => w.sent.at(-1)?.kind === 'close', '请求线程关闭');
  assert.deepEqual([c.m.failed(), c.has(LARGE)], [5, true]);
  c.m.begin(6);
  assert.equal(c.m.failed(), 6);
  w.exit();
  await until(() => !c.has(LARGE), '文件已删除');
  await until(() => !c.ready().includes('best'), '状态已更新');
  assert.deepEqual([c.has(STREAM), c.has(WHOLE), c.has(VAD), c.workers.length], [true, true, true, 1]);
  c.act({ action: 'download', pack: 'best' });
  await until(() => c.workers.length === 2, '线程重新启动');
  const leaving = c.m.unload();
  c.workers[1]?.exit();
  await leaving;
});

test('删除未选用的档位：线程保持运行，所选档位的文件保留', async t => {
  const c = await mount(t, { config: { tier: 'accurate' }, dataDir: dataWith([STREAM, WHOLE, LARGE, VAD]) });
  c.act({ action: 'remove', pack: 'best' });
  await until(() => !c.has(LARGE), '文件已删除');
  assert.deepEqual([PACKS.accurate.every(c.has), c.workers.length, c.workers[0]?.exited], [true, 1, false]);
  await c.m.unload();
});

test('下载途中卸载：保留下载记录，重新加载后继续下载该档位并启动线程；取消下载则不再继续', async t => {
  const dataDir = dataWith([]);
  const stored = new Map<string, unknown>();
  // 不结束的回应，中止时断开
  const stuck: typeof fetch = (_input, init) => Promise.resolve(new Response(new ReadableStream({
    start(ctl) { init?.signal?.addEventListener('abort', () => { ctl.error(init.signal?.reason); }); },
  })));
  const first = await mount(t, { dataDir, stored, fetch: stuck });
  first.act({ action: 'download', pack: 'instant' });
  await until(() => first.asked.length > 0, '开始请求');
  await first.m.unload();
  assert.equal(stored.size, 1);
  const again = await mount(t, { dataDir, stored });
  await until(() => again.workers.length === 1, '线程启动');
  assert.equal(stored.size, 0);
  await again.m.unload();

  const c = await mount(t, { fetch: stuck });
  c.act({ action: 'download', pack: 'instant' });
  await until(() => c.asked.length > 0, '开始请求');
  c.act({ action: 'cancel' });
  await until(() => c.shown.at(-1)?.library.downloading === null, '下载停止');
  assert.deepEqual([c.stored.size, c.shown.at(-1)?.library.downloadFault, c.workers.length], [0, null, 0]);
  await c.m.unload();
});

test('线程出错的原因写进状态；不认识的操作和档位忽略，格式不对的状态不接受', async t => {
  const c = await mount(t, { dataDir: dataWith(PACKS.instant) });
  c.workers[0]?.reply({ kind: 'broken', error: 'bad model' });
  assert.equal(c.shown.at(-1)?.engineFault, 'cannot load models: bad model');
  const good = c.shown.at(-1) ?? assert.fail('没有状态');
  for (const bad of [null, { action: 'download' }, { action: 'download', pack: 'x' }, { action: 'other', pack: 'best' }]) c.act(bad);
  assert.deepEqual([c.shown.at(-1), c.asked], [good, []]);
  await c.m.unload();

  assert.deepEqual(readState(good), good);
  for (const bad of [null, { ...good, tier: 'x' }, { ...good, library: null }, { ...good, library: { ...good.library, downloading: 'x' } }, { ...good, engineFault: 1 }]) assert.equal(readState(bad), null);
});
