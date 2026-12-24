// 本地的翻译服务(components/mt-local)：提示词、模型文件的下载和删除、翻译的调度、主进程部分。
// 模型、下载和磁盘空间都用假的，不加载原生库、不联网。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Caller, MainContext } from '@konkon-lab/foxpanel-sdk';
import { PART } from '../components/_shared/download.ts';
import { PROCESS_ONLY } from '../components/_shared/caller.ts';
import { languageName } from '../components/_shared/language.ts';
import type { ModelFile } from '../components/_shared/model-library.ts';
import { MODELS } from '../components/mt-local/src/channels.ts';
import { Desk, NO_MODEL } from '../components/mt-local/src/desk.ts';
import type { Engine } from '../components/mt-local/src/engine.ts';
import { localTranslator } from '../components/mt-local/src/main.ts';
import { MODEL, SOURCES, threadsOf } from '../components/mt-local/src/models.ts';
import { promptFor } from '../components/mt-local/src/prompt.ts';
import { readState, type LocalState } from '../components/mt-local/src/state.ts';
import { Owned } from '../src/component-host/owned.ts';
import { ServedTable } from '../src/component-host/served.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import type { AppInfo } from '../src/shared/public/main.ts';

const DIR = path.resolve(import.meta.dirname, '..', 'components', 'mt-local');
const MT: Caller = { component: 'yanuo.mt', where: 'process' };
const CONTENT = Buffer.from('a small stand-in for the model file');
const FILE: ModelFile = { name: 'model.gguf', bytes: CONTENT.length, sha256: crypto.createHash('sha256').update(CONTENT).digest('hex'), urls: ['https://models.test/model.gguf'] };
const PLENTY = 1024 ** 4;

async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(`等待超时：${what}`);
}

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-local-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('清单：合格，提供 translator，线程数的范围和收窄一样', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'component.json'), 'utf8')) as { config: { dict: { threads: { meta: { default: number; min: number; max: number } } } } };
  const r = parseManifest(raw);
  if (!r.ok) assert.fail(r.errors.join('；'));
  assert.deepEqual(r.manifest.provides, ['translator']);
  assert.deepEqual([r.manifest.enabled, r.manifest.main, r.manifest.window], [false, 'main.js', 'window.js']);
  const { default: normal, min, max } = raw.config.dict.threads.meta;
  assert.deepEqual([threadsOf(min), threadsOf(max), threadsOf(undefined)], [min, max, normal]);
  for (const bad of [min - 1, max + 1, 2.5, '4', null]) assert.equal(threadsOf(bad), normal);
});

test('模型文件：每个下载源的地址均固定指定提交', () => {
  assert.match(MODEL.sha256, /^[0-9a-f]{64}$/);
  assert.ok(SOURCES.length > 0);
  for (const source of SOURCES) assert.match(source, /^https:\/\/.+\/resolve\/[0-9a-f]{40}$/);
  assert.deepEqual(MODEL.urls, SOURCES.map(source => `${source}/${MODEL.name}`));
  assert.equal(MODEL.name, 'Hy-MT3-1.8B-IQ4_XS.gguf');
});

test('提示词：目标语言使用中文名，翻译组件的十种目标语言均可识别', () => {
  const names = ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'yue', 'fr', 'de', 'es', 'ru'].map(tag => languageName(tag, 'zh-Hans'));
  assert.deepEqual(names, ['日语', '英语', '简体中文', '繁体中文', '韩语', '粤语', '法语', '德语', '西班牙语', '俄语']);
  assert.equal(promptFor('你好', 'ja'), '将以下文本翻译为日语，注意只需要输出翻译后的结果，不要额外解释：\n\n你好');
  assert.equal(promptFor('你好', 'not a tag'), null);
});

test('提示词：原文含用语表中的词时附加其译法，目标语言无对应译法时不附加；标签不区分大小写和地区', () => {
  assert.match(promptFor('我的头显快没电了', 'ja') ?? '', /^参考下面的翻译：\n头显 翻译成 ヘッドセット\n将以下文本翻译为日语/);
  assert.match(promptFor('头显和手柄都没电了', 'en') ?? '', /头显 翻译成 headset\n手柄 翻译成 controller\n/);
  assert.match(promptFor('我的头显快没电了', 'fr') ?? '', /^将以下文本翻译为法语/);
  assert.match(promptFor('我的头显快没电了', 'JA') ?? '', /头显 翻译成 ヘッドセット\n将以下文本翻译为日语/);
  assert.match(promptFor('我的头显快没电了', 'en-us') ?? '', /头显 翻译成 headset\n/);
});

// 假模型：回答是提示词最后一行加上前后的空白，交给它的提示词都记在 asked 里；hold 为真时等到中止才结束
function fakeModel() {
  const m = {
    loads: 0, closes: 0, busy: 0, most: 0, hold: false, asked: [] as string[],
    load: (): Promise<Engine> => {
      m.loads++;
      return Promise.resolve({
        async answer(prompt, signal) {
          m.asked.push(prompt);
          m.most = Math.max(m.most, ++m.busy);
          try {
            if (m.hold) await new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason as Error)); });
            await new Promise(resolve => setImmediate(resolve));
            return ` <${prompt.split('\n').at(-1) ?? ''}>\n`;
          } finally {
            m.busy--;
          }
        },
        close: () => { m.closes++; return Promise.resolve(); },
      });
    },
  };
  return m;
}

const never = new AbortController().signal;

test('调度：逐句处理，仅加载一次；空闲超时后释放模型，下一句时重新加载', async () => {
  const model = fakeModel();
  const desk = new Desk({ load: model.load, idleMs: 30, ready: () => true, log: () => undefined, changed: () => undefined });
  assert.deepEqual(await Promise.all(['a', 'b', 'c'].map(p => desk.answer(p, never))), [' <a>\n', ' <b>\n', ' <c>\n']);
  assert.deepEqual([model.loads, model.most], [1, 1]);
  await until('释放模型', () => model.closes === 1);
  await desk.answer('d', never);
  assert.equal(model.loads, 2);
  await desk.close();
  assert.equal(model.closes, 2);
});

test('调度：某句超时后，后续语句正常处理；停用时中止进行中的语句，不再处理后续语句', async () => {
  const model = fakeModel();
  const desk = new Desk({ load: model.load, idleMs: 60_000, ready: () => true, log: () => undefined, changed: () => undefined });
  model.hold = true;
  const stop = new AbortController();
  const late = desk.answer('a', stop.signal);
  await until('开始做', () => model.busy === 1);
  stop.abort(new Error('late'));
  await assert.rejects(late, /late/);
  model.hold = false;
  assert.equal(await desk.answer('b', never), ' <b>\n');
  model.hold = true;
  const cut = desk.answer('c', never);
  await until('开始做', () => model.busy === 1);
  const closed = desk.close();
  await assert.rejects(cut, /closing/);
  await closed;
  assert.equal(model.closes, 1);
  await assert.rejects(desk.answer('d', never), /closing/);
});

test('调度：排队中的语句中止时立即失败，轮到时不再处理；模型文件未下载完整时不加载，也不视为加载出错', async () => {
  const model = fakeModel();
  let ready = true;
  const desk = new Desk({ load: model.load, idleMs: 60_000, ready: () => ready, log: () => undefined, changed: () => undefined });
  model.hold = true;
  const first = new AbortController();
  const a = desk.answer('a', first.signal);
  await until('开始做', () => model.busy === 1);
  const second = new AbortController();
  const b = desk.answer('b', second.signal);
  second.abort(new Error('gave up'));
  await assert.rejects(b, /gave up/);
  assert.equal(model.busy, 1);
  first.abort(new Error('late'));
  await assert.rejects(a, /late/);
  model.hold = false;
  assert.equal(await desk.answer('c', never), ' <c>\n');
  assert.equal(model.most, 1);

  // 释放模型及其后续操作在队列中作为同一项：排在其后的语句执行时文件已不存在
  const order: string[] = [];
  const gone = desk.vacate(() => { order.push(`closed ${model.closes}`); ready = false; return Promise.resolve(); });
  const after = desk.answer('d', never);
  await gone;
  await assert.rejects(after, { message: NO_MODEL });
  assert.deepEqual([order, model.loads, desk.error], [['closed 1'], 1, null]);
  await desk.close();
});

test('调度：加载失败时记录原因，再次加载成功后清除', async () => {
  const model = fakeModel();
  let broken = true;
  let changes = 0;
  const desk = new Desk({
    load: () => (broken ? Promise.reject(new Error('bad file')) : model.load()),
    idleMs: 60_000, ready: () => true, log: () => undefined, changed: () => { changes++; },
  });
  await assert.rejects(desk.answer('a', never), /bad file/);
  assert.deepEqual([desk.error?.message, changes], ['bad file', 1]);
  // 即将变更模型文件(删除)：清除上次加载失败的原因
  await desk.vacate(() => Promise.resolve());
  assert.deepEqual([desk.error, changes], [null, 2]);
  await assert.rejects(desk.answer('a', never), /bad file/);
  broken = false;
  await desk.answer('a', never);
  assert.deepEqual([desk.error, changes], [null, 4]);
  await desk.close();
});

interface Mounted {
  ready?: boolean;      // 模型文件已经在
  active?: boolean;     // 选中的翻译服务是它
  space?: number;
  fetch?: typeof fetch;
  deadline?: () => AbortSignal;    // 一句翻译的时限；不给时永不到
  stored?: Map<string, unknown>;   // 组件数据；几次加载共用一份时传进来
  dataDir?: string;                // 数据文件夹；几次加载共用一个时传进来
}

// 开着、清单里写了用翻译服务的组件
const USER = { id: 'yanuo.mt', active: true, manifest: { requires: { translator: { optional: true } } } };

// 主进程部分运行于模拟上下文：translate 模拟翻译组件发起调用，send 模拟主窗口发送总线消息，select 切换是否被选用，
// components 换装着的组件，dispose 像宿主那样卸载、等清理做完；published 是它发布过的状态
function mount(t: TestContext, o: Mounted = {}) {
  const dataDir = o.dataDir ?? tempDir(t);
  const at = path.join(dataDir, 'mt-local', 'models', FILE.name);
  if (o.ready) {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, CONTENT);
  }
  const model = fakeModel();
  const on = new Map<string, (v: unknown) => void>();
  const disposers: (() => unknown)[] = [];
  let impl: Record<string, (caller: Caller, ...args: unknown[]) => unknown> = {};
  let appChanged: () => void = () => undefined;
  const info = { components: [USER] };
  // 组件进程里的登记表：生效没有、被用着没有由它按应用信息算
  const served = new ServedTable(info as unknown as AppInfo, (_id, _what, fn) => { fn(); });
  const m = {
    at, model,
    published: [] as unknown[],
    logs: [] as string[],
    states: [] as LocalState[],
    status: null as unknown,
    translate: (text: unknown, target: unknown = 'ja', prompt: unknown = '', caller: Caller = MT): Promise<unknown> => Promise.resolve().then(() => impl['translate']?.(caller, text, target, prompt)),
    send: (channel: string, v?: unknown): void => { on.get(channel)?.(v); },
    select: (active: boolean): void => { served.setActive('translator', 'yanuo.mt-local', active); },
    components: (list: typeof info.components): void => {
      info.components = list;
      served.setInfo(info as unknown as AppInfo);
      appChanged();
    },
    dispose: async (): Promise<void> => { await Promise.all(disposers.splice(0).map(d => d())); },
  };
  const ctx = {
    id: 'yanuo.mt-local', config: {}, dataDir,
    storage: {
      get: (key: string) => Promise.resolve(o.stored?.get(key) ?? null),
      set: (key: string, value: unknown) => { o.stored?.set(key, value); return Promise.resolve(); },
      delete: (key: string) => { o.stored?.delete(key); return Promise.resolve(); },
    },
    app: { info, watch: (fn: () => void) => { appChanged = fn; return () => undefined; } },
    bus: {
      on: (channel: string, fn: (v: unknown) => void) => { on.set(channel, fn); },
      send: (channel: string) => assert.fail(`总线上不发 ${channel}`),
    },
    state: { set: (v: unknown) => { m.states.push(readState(structuredClone(v)) ?? assert.fail('状态的格式不对')); } },
    status: { set: (item: unknown) => { m.status = item; } },
    relay: {
      serve: (name: string, calls: typeof impl) => {
        assert.equal(name, 'translator');
        impl = calls;
        return served.serve(name, 'yanuo.mt-local', calls, new Owned(), { open: () => undefined, publish: state => { m.published.push(state); }, close: () => undefined });
      },
    },
    log: (text: string) => { m.logs.push(text); },
    effect: (make: () => () => unknown) => { disposers.push(make()); },
  };
  localTranslator({
    load: model.load, file: FILE, space: () => Promise.resolve(o.space ?? PLENTY), deadline: o.deadline ?? (() => never),
    fetch: o.fetch ?? (() => Promise.resolve(new Response(CONTENT))),
  }).apply(ctx as unknown as MainContext);
  if (o.active) m.select(true);
  t.after(m.dispose);
  return m;
}

test('翻译：移除译文首尾空白；过长、目标语言无法识别或由页面发起的调用均返回失败', async t => {
  const m = mount(t, { ready: true });
  assert.equal(await m.translate('你好'), '<你好>');
  await assert.rejects(m.translate('长'.repeat(251)), /too long: at most 250 CJK characters or 500 letters/);
  assert.equal(await m.translate('a'.repeat(500)), `<${'a'.repeat(500)}>`);
  await assert.rejects(m.translate('a'.repeat(501)), /too long/);
  await assert.rejects(m.translate('你好', 'not a tag'), /unknown target language/);
  await assert.rejects(m.translate('你好', 'ja', '', { component: 'yanuo.mt', where: 'panel' } as unknown as Caller), { message: PROCESS_ONLY });
  assert.equal(m.model.loads, 1);
});

test('翻译：发布的状态表明不使用提示词；提供提示词时，传给模型的文本不变', async t => {
  const m = mount(t, { ready: true });
  assert.deepEqual(m.published, [{ prompt: false }]);
  assert.equal(await m.translate('你好', 'ja', 'be formal'), '<你好>');
  assert.equal(await m.translate('你好', 'ja'), '<你好>');
  const whole = '将以下文本翻译为日语，注意只需要输出翻译后的结果，不要额外解释：\n\n你好';
  assert.deepEqual(m.model.asked, [whole, whole]);
});

test('翻译：单句超时返回失败，下一句正常处理', async t => {
  // 每一句各有一个时限，由测试到点
  const limits: AbortController[] = [];
  const m = mount(t, { ready: true, deadline: () => {
    const limit = new AbortController();
    limits.push(limit);
    return limit.signal;
  } });
  m.model.hold = true;
  const late = m.translate('你好');
  await until('开始翻译', () => m.model.busy === 1);
  limits[0]?.abort(new Error('too slow'));
  await assert.rejects(late, /too slow/);
  m.model.hold = false;
  assert.equal(await m.translate('再见'), '<再见>');
  assert.deepEqual([m.model.loads, limits.length], [1, 2]);
});

test('未下载模型：仍然登记，翻译返回失败，不加载', async t => {
  const m = mount(t, { active: true });
  await assert.rejects(m.translate('你好'), /not downloaded/);
  assert.equal(m.model.loads, 0);
  assert.deepEqual([m.states.at(-1)?.ready, m.states.at(-1)?.have, m.states.at(-1)?.total], [false, 0, FILE.bytes]);
});

test('被选用时预先加载，取消选用时释放模型', async t => {
  const m = mount(t, { ready: true });
  assert.equal(m.model.loads, 0);
  m.select(true);
  await until('加载', () => m.model.loads === 1);
  m.select(false);
  await until('释放模型', () => m.model.closes === 1);
});

test('使用翻译服务的组件停用时释放模型，重新启用时加载', async t => {
  const m = mount(t, { ready: true, active: true });
  await until('加载', () => m.model.loads === 1);
  m.components([{ ...USER, active: false }]);
  await until('释放模型', () => m.model.closes === 1);
  m.components([USER]);
  await until('加载', () => m.model.loads === 2);
});

test('卸载：模型释放完成后清理才结束', async t => {
  const m = mount(t, { ready: true, active: true });
  await until('加载', () => m.model.loads === 1);
  const done = m.dispose();
  assert.equal(m.model.closes, 0);
  await done;
  assert.equal(m.model.closes, 1);
});

test('下载：下载完成并校验后移至目标位置，已被选用时随即加载；删除时释放模型后删除文件', async t => {
  const m = mount(t, { active: true });
  m.send(MODELS, { action: 'download' });
  await until('加载', () => m.model.loads === 1);
  assert.deepEqual(fs.readFileSync(m.at), CONTENT);
  assert.ok(m.states.some(s => s.downloading));
  assert.deepEqual([m.states.at(-1)?.ready, m.states.at(-1)?.downloading, m.status], [true, false, null]);
  m.send(MODELS, { action: 'remove' });
  await until('删掉', () => !fs.existsSync(m.at));
  await until('状态', () => m.states.at(-1)?.ready === false);
  assert.equal(m.model.closes, 1);
});

test('下载：取消后保留部分下载的文件，不视为出错；磁盘空间不足时不下载，状态中包含所需空间', async t => {
  const half = (_url: unknown, init?: RequestInit): Promise<Response> => Promise.resolve(new Response(new ReadableStream({
    start(c) {
      c.enqueue(CONTENT.subarray(0, 10));
      init?.signal?.addEventListener('abort', () => c.error(init.signal?.reason));
    },
  })));
  const kept = new Map<string, unknown>();
  const m = mount(t, { fetch: half as typeof fetch, stored: kept });
  m.send(MODELS, { action: 'download' });
  await until('下到一半', () => fs.existsSync(m.at + PART) && fs.statSync(m.at + PART).size === 10);
  assert.equal(kept.size, 1);
  m.send(MODELS, { action: 'cancel' });
  await until('停下', () => m.states.at(-1)?.downloading === false);
  assert.deepEqual([m.states.at(-1)?.have, m.states.at(-1)?.downloadFault, kept.size], [10, null, 0]);

  // 重新加载(设置已更改)：停止进行中的下载，下次加载时继续完成；用户取消的下载不再继续
  const stored = new Map<string, unknown>();
  const dataDir = tempDir(t);
  const first = mount(t, { fetch: half as typeof fetch, stored, dataDir });
  first.send(MODELS, { action: 'download' });
  await until('下到一半', () => fs.existsSync(first.at + PART) && fs.statSync(first.at + PART).size === 10);
  await first.dispose();
  assert.equal(stored.size, 1);
  const rest = (_url: unknown, init?: RequestInit): Promise<Response> => {
    assert.equal(new Headers(init?.headers).get('range'), 'bytes=10-');
    return Promise.resolve(new Response(CONTENT.subarray(10), { status: 206, headers: { 'content-range': `bytes 10-${CONTENT.length - 1}/${CONTENT.length}` } }));
  };
  const second = mount(t, { fetch: rest as typeof fetch, stored, dataDir });
  await until('下完', () => second.states.at(-1)?.ready === true);
  await until('记录清掉', () => stored.size === 0);
  assert.deepEqual(fs.readFileSync(second.at), CONTENT);

  const full = mount(t, { space: 5 });
  full.send(MODELS, { action: 'download' });
  await until('报错', () => full.states.at(-1)?.downloadFault != null);
  const fault = full.states.at(-1)?.downloadFault;
  assert.ok(fault?.kind === 'disk' && fault.free === 5 && fault.need > FILE.bytes);
});
